import { ConflictException, NotFoundException } from '@nestjs/common';
import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { withManyNotices } from '../../test/utils/notice-mocks';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CalendarLessonsService } from '../calendar/calendar-lessons.service';
import { CoverService, emptyEffects, lessonsOf, merge, NOTICE_PIECE_LESSONS, NOTICES_BUDGET_MS, NOTICES_IN_THE_DECISION_MAX, piecesOf, type CoverEffects } from './cover.service';
import { SUPERVISED_STUDY_NOTE } from './cover-decisions';

/** A call of app.substitute_noted_lessons (src/lesson-log/substitute-noted.ts). */
const noteQuery = (statement: unknown) =>
  ((statement as { strings?: string[] }).strings ?? []).join('?').includes('app.substitute_noted_lessons(');

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const LESSON = '44444444-4444-4444-8444-444444444444';
const LESSON_B = '45454545-4545-4545-8545-454545454545';
const ABSENCE = '55555555-5555-4555-8555-555555555555';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const S = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const T = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const NOW = new Date('2026-10-14T06:00:00.000Z');
const START = new Date('2026-10-14T08:00:00.000Z');
const END = new Date('2026-10-14T09:00:00.000Z');

type Teacher = { teacherId: string; role: 'LEAD' | 'ASSISTANT' | 'SUBSTITUTE' };

describe('CoverService', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let realtime: { notifyLessonChanged: jest.Mock; notifyLessonsChanged: jest.Mock; notifyCoverBoardChanged: jest.Mock };
  let notifications: { notifyUsers: jest.Mock; recipientsForLessons: jest.Mock; outboxMark: jest.Mock; outboxTruncate: jest.Mock; childrenToName: jest.Mock };
  let cover: CoverService;
  let calendar: CalendarLessonsService;

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    realtime = {
      notifyLessonChanged: jest.fn().mockResolvedValue(undefined),
      notifyLessonsChanged: jest.fn().mockResolvedValue(undefined),
      notifyCoverBoardChanged: jest.fn(),
    };
    notifications = withManyNotices({ notifyUsers: jest.fn().mockResolvedValue(1), recipientsForLessons: jest.fn().mockResolvedValue([]), outboxMark: jest.fn().mockReturnValue(0), outboxTruncate: jest.fn(), childrenToName: jest.fn().mockResolvedValue(new Map()) });
    calendar = new CalendarLessonsService(
      prisma as unknown as PrismaService,
      realtime as unknown as RealtimeService,
      notifications as unknown as NotificationsService,
    );
    cover = new CoverService(
      prisma as unknown as PrismaService,
      realtime as unknown as RealtimeService,
      notifications as unknown as NotificationsService,
      calendar,
    );
    jest.spyOn(cover, 'now').mockReturnValue(NOW);
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
  });

  const lessonRow = (overrides: Record<string, unknown> = {}) => ({
    id: LESSON,
    schoolId: SCHOOL,
    status: 'SCHEDULED',
    cancelCause: null,
    note: null,
    date: new Date('2026-10-14T00:00:00.000Z'),
    startsAt: START,
    endsAt: END,
    roomId: null,
    subjectId: 'subj',
    studentGroupId: 'grp',
    subject: { name: 'Matematik' },
    teachers: [{ teacherId: A, role: 'LEAD' }] as Teacher[],
    extraGroups: [],
    participants: [],
    ...overrides,
  });

  const decision = (overrides: Record<string, unknown> = {}) => ({
    id: 'dec-1',
    absenceId: ABSENCE,
    calendarLessonId: LESSON,
    absentTeacherId: A,
    removedTeachers: [{ teacherId: A, role: 'LEAD' }],
    decision: 'SUBSTITUTE',
    substituteId: S,
    previousNote: null,
    decidedAt: new Date('2026-10-13T12:00:00.000Z'),
    ...overrides,
  });

  /** The world: one absence of A over the day, the lesson, and the decisions on it. */
  const world = (lesson: Record<string, unknown> = {}, decisions: Record<string, unknown>[] = [], away: string[] = []) => {
    tx.teacherAbsence.findUnique.mockResolvedValue({
      id: ABSENCE,
      userId: A,
      startsAt: new Date('2026-10-13T22:00:00.000Z'),
      endsAt: new Date('2026-10-14T22:00:00.000Z'),
      status: 'ACTIVE',
    });
    tx.calendarLesson.findUnique.mockResolvedValue(lessonRow(lesson));
    tx.teacherAbsenceCover.findMany.mockResolvedValue(decisions);
    tx.teacherAbsence.findMany.mockResolvedValue(away.map((userId) => ({ id: `abs-${userId}`, userId, startsAt: START, endsAt: END })));
    tx.user.findUnique.mockResolvedValue({ id: S, role: 'TEACHER', isActive: true });
    // Everybody asked about by id is in the school, unless a test says who is not.
    tx.user.findMany.mockImplementation(({ where }: { where?: { id?: { in?: string[] } } }) => Promise.resolve((where?.id?.in ?? []).map((id) => ({ id }))));
    tx.calendarLesson.findFirst.mockResolvedValue(null);
    tx.calendarLesson.update.mockResolvedValue({ id: LESSON, status: 'SCHEDULED', note: null });
    // What the notices read of the lessons.
    tx.calendarLesson.findMany.mockImplementation(({ where }: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve((where?.id?.in ?? [LESSON]).map((id) => lessonRow({ ...lesson, id }))),
    );
  };

  const codeOf = async (promise: Promise<unknown>) => {
    const error = await promise.then(() => null, (e: unknown) => e);
    return (error as { getResponse?: () => { code?: string } } | null)?.getResponse?.().code ?? String(error);
  };

  describe('the notices of a decision', () => {
    it('tells somebody who comes onto a released pass that it goes ahead, but not when they are the one deciding', async () => {
      tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      tx.calendarLesson.findMany.mockResolvedValue([lessonRow()]);
      const admin = testUser({ schoolId: SCHOOL, userId: A });
      const effects = { lessonIds: [], dates: [], notices: [{ kind: 'ARRIVING', userId: A, lessonId: LESSON }, { kind: 'ARRIVING', userId: S, lessonId: LESSON }], classNotices: [] };

      await (cover as unknown as { tellIn: (...args: unknown[]) => Promise<void> }).tellIn(tx, admin, effects, 'key', false);

      expect(notifications.notifyUsers.mock.calls.map(([, notice]) => [notice.type, notice.userIds, notice.idempotencyKey])).toEqual([
        ['LESSON_REINSTATED', [S], `key:${LESSON}:${S}:ARRIVING`],
      ]);
    });
  });

  describe('decide', () => {
    it('decides through the store it is given (a day’s apply): the pair is read from it and the assignment is handed it, and the transaction is asked for neither', async () => {
      const assign = jest.spyOn(calendar, 'assignInTransaction').mockResolvedValue({ notices: [], removed: [], result: { warnings: [] } } as never);
      const store = {
        absence: jest.fn().mockResolvedValue({ id: ABSENCE, userId: A, startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-14T22:00:00.000Z'), status: 'ACTIVE' }),
        lesson: jest.fn().mockResolvedValue(lessonRow()),
        decisionsOn: jest.fn().mockResolvedValue([]),
        absentAmong: jest.fn().mockResolvedValue(new Set()),
        openQuestions: jest.fn().mockResolvedValue([]),
      };
      await cover.decideInTransaction(tx as never, { lessonId: LESSON, absenceId: ABSENCE, kind: 'SUBSTITUTE', substituteId: S, expected: 'OPEN' }, testUser(), store as never);
      expect(store.absence).toHaveBeenCalledWith(ABSENCE);
      expect(store.openQuestions).toHaveBeenCalledWith(ABSENCE, LESSON, S);
      expect(tx.teacherAbsence.findUnique).not.toHaveBeenCalled();
      expect(tx.coverRequestLesson.findMany).not.toHaveBeenCalled();
      expect(assign).toHaveBeenCalledWith(tx, LESSON, S, A, expect.anything(), expect.objectContaining({ locked: true, store }));
      // And only a vikarie is decided through one.
      await expect(cover.decideInTransaction(tx as never, { lessonId: LESSON, absenceId: ABSENCE, kind: 'CANCELLED', expected: 'OPEN' }, testUser(), store as never)).rejects.toThrow('vikarie only');
    });

    it('SUBSTITUTE replaces only the absent teacher, under the publication lock, and records the decision', async () => {
      world({ teachers: [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }] });
      const order: string[] = [];
      tx.$queryRaw = jest.fn().mockImplementation(() => {
        order.push('publication');
        return Promise.resolve([]);
      });
      tx.$executeRaw = jest.fn().mockImplementation((sql: { sql: string }) => {
        order.push(sql.sql.includes('UNION SELECT v FROM unnest') ? 'people' : sql.sql.includes('FOR KEY SHARE') ? 'absent' : sql.sql.includes('FOR UPDATE') ? 'lesson' : 'teacher');
        return Promise.resolve(1);
      });

      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUBSTITUTE', substituteId: S, expected: 'OPEN' }, testUser());

      expect(order.slice(0, 6)).toEqual(['publication', 'people', 'absent', 'absent', 'lesson', 'teacher']);
      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({
        where: { calendarLessonId: LESSON, teacherId: { in: [A] } },
      });
      expect(tx.teacherAbsenceCover.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          absenceId: ABSENCE,
          absentTeacherId: A,
          decision: 'SUBSTITUTE',
          removedTeachers: [{ teacherId: A, role: 'LEAD' }],
          substituteId: S,
        }),
      });
      // After the commit: the substitute's notice, the teacher apps, the board.
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ userIds: [S], type: 'LESSON_SUBSTITUTE' }));
      expect(realtime.notifyLessonsChanged).toHaveBeenCalledWith(tx, [LESSON]);
      expect(realtime.notifyCoverBoardChanged).toHaveBeenCalledWith(SCHOOL, '2026-10-14', '2026-10-14');
    });

    it('a vikarie put on the lesson settles the question that asked for it: the colleagues who had not answered are told it is taken, the vikarie put there is not', async () => {
      world({ teachers: [{ teacherId: A, role: 'LEAD' }] });
      tx.coverRequestLesson.findMany.mockResolvedValue([
        { request: { id: 'req-1', lessons: [{ calendarLessonId: LESSON }, { calendarLessonId: LESSON_B }], recipients: [{ userId: B }, { userId: T }] } },
      ]);

      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUBSTITUTE', substituteId: S, expected: 'OPEN' }, testUser());

      // Asked for with the chosen vikarie left out (they get the booking instead).
      expect(tx.coverRequestLesson.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { open: true, absenceId: ABSENCE, calendarLessonId: LESSON } }),
      );
      const closed = notifications.notifyUsers.mock.calls.find(([, options]) => options.type === 'COVER_REQUEST_CLOSED');
      expect(closed).toBeDefined();
      expect(closed![1].userIds).toEqual([B, T]);
      expect(closed![1].meta).toMatchObject({ requestId: 'req-1', reason: 'TAKEN', lessonCount: expect.any(Number) });
    });

    it('a decision that is not a vikarie (självstudier, inställd, medlärare) tells no colleague anything about a question', async () => {
      world({ teachers: [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }] });
      tx.coverRequestLesson.findMany.mockResolvedValue([
        { request: { id: 'req-1', lessons: [{ calendarLessonId: LESSON }], recipients: [{ userId: T }] } },
      ]);
      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CO_TEACHER', expected: 'OPEN' }, testUser());
      expect(notifications.notifyUsers.mock.calls.some(([, options]) => options.type === 'COVER_REQUEST_CLOSED')).toBe(false);
    });

    it('a stale SUBSTITUTE decision (its substitute gone) is replaced in place, keeping the rows it removed', async () => {
      world({ teachers: [] }, [decision({ substituteId: T })]);

      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUBSTITUTE', substituteId: S, expected: 'OPEN' }, testUser());

      expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
      expect(tx.teacherAbsenceCover.update).toHaveBeenCalledWith({
        where: { id: 'dec-1' },
        data: expect.objectContaining({ decision: 'SUBSTITUTE', substituteId: S, removedTeachers: [{ teacherId: A, role: 'LEAD' }] }),
      });
    });

    it('a stale SUBSTITUTE decision whose substitute is away themself: the new substitute takes THEIR row, and they are told', async () => {
      world({ teachers: [{ teacherId: T, role: 'SUBSTITUTE' }] }, [decision({ substituteId: T })], [T]);

      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUBSTITUTE', substituteId: S, expected: 'OPEN' }, testUser());

      // One vikarie on the lesson, not the away one beside the new one.
      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({
        where: { calendarLessonId: LESSON, teacherId: { in: [T] } },
      });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ userIds: [T], type: 'LESSON_COVER_WITHDRAWN' }));
    });

    it('a CO_TEACHER decision on a lesson nobody is left on is open: a vikarie can be decided over it', async () => {
      world({ teachers: [] }, [decision({ decision: 'CO_TEACHER', substituteId: null })]);

      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUBSTITUTE', substituteId: S, expected: 'OPEN' }, testUser());

      expect(tx.teacherAbsenceCover.update).toHaveBeenCalledWith({
        where: { id: 'dec-1' },
        data: expect.objectContaining({ decision: 'SUBSTITUTE', substituteId: S }),
      });
    });

    it('COVER_STALE when the status the admin saw is not the status now, with the current one', async () => {
      world({ teachers: [{ teacherId: B, role: 'ASSISTANT' }] }, [decision({ decision: 'CO_TEACHER', substituteId: null })]);
      const error = await cover
        .decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', expected: 'OPEN' }, testUser())
        .catch((e: unknown) => e);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'COVER_STALE', params: { current: 'HANDLED' } });
      expect(await codeOf(cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', expected: 'HANDLED' }, testUser()))).toBe(
        'COVER_STALE',
      );
    });

    it('COVER_LESSON_HELD for a lesson that has ended; COVER_LESSON_STARTED for a cancel once it has begun', async () => {
      world({ startsAt: new Date('2026-10-14T04:00:00.000Z'), endsAt: new Date('2026-10-14T05:00:00.000Z') });
      expect(await codeOf(cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUPERVISED_STUDY', expected: 'OPEN' }, testUser()))).toBe(
        'COVER_LESSON_HELD',
      );
      world({ startsAt: new Date('2026-10-14T05:30:00.000Z'), endsAt: new Date('2026-10-14T06:30:00.000Z') });
      expect(await codeOf(cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', expected: 'OPEN' }, testUser()))).toBe(
        'COVER_LESSON_STARTED',
      );
      // Självstudier is still possible until it ends.
      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUPERVISED_STUDY', expected: 'OPEN' }, testUser());
    });

    it('COVER_NOT_AFFECTED when the absent teacher is not on the lesson and nothing was decided; 404 for an unknown absence', async () => {
      world({ teachers: [{ teacherId: B, role: 'LEAD' }] });
      expect(await codeOf(cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', expected: 'OPEN' }, testUser()))).toBe(
        'COVER_NOT_AFFECTED',
      );
      tx.teacherAbsence.findUnique.mockResolvedValue(null);
      await expect(cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', expected: 'OPEN' }, testUser())).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('CANCELLED cancels with TEACHER_UNAVAILABLE and no reason, and records the decision removing nobody', async () => {
      world();
      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', expected: 'OPEN' }, testUser());
      expect(tx.calendarLesson.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { status: 'CANCELLED', note: null, cancelCause: 'TEACHER_UNAVAILABLE' } }),
      );
      expect(tx.teacherAbsenceCover.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ decision: 'CANCELLED', removedTeachers: [], substituteId: null }),
      });
    });

    it('the class, its guardians and the outgoing teachers are told in the decision\'s own transaction, as the old page tells them — never why', async () => {
      notifications.recipientsForLessons.mockResolvedValue(['pupil', 'parent']);
      world({ teachers: [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }] });
      let committed = false;
      prisma.withRls.mockImplementation((_user: unknown, body: (client: unknown) => unknown) => {
        const result = Promise.resolve(body(tx));
        return result.then((value) => {
          committed = true;
          return value;
        });
      });
      const seen: boolean[] = [];
      notifications.notifyUsers.mockImplementation(() => {
        seen.push(committed);
        return Promise.resolve(1);
      });

      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUBSTITUTE', substituteId: S, expected: 'OPEN' }, testUser());
      const classNotice = notifications.notifyUsers.mock.calls.find(([, arg]) => arg.userIds.includes('pupil'))?.[1];
      // The absent teacher leaves and is told; the co-teacher stays and the vikarie has their own notice.
      expect(classNotice).toMatchObject({ type: 'LESSON_SUBSTITUTE', userIds: ['pupil', 'parent', A] });
      expect(Object.keys(classNotice.meta).sort()).toEqual(['startsAt', 'subjectName']);
      // Written before the commit, with the decision: they come with it or not at all (g1 of the time-limit review).
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((wasCommitted) => !wasCommitted)).toBe(true);

      notifications.notifyUsers.mockClear();
      world();
      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', expected: 'OPEN' }, testUser());
      const cancelled = notifications.notifyUsers.mock.calls.find(([, arg]) => arg.userIds.includes('pupil'))?.[1];
      expect(cancelled).toMatchObject({ type: 'LESSON_CANCELLED', userIds: ['pupil', 'parent', A] });
      expect(Object.keys(cancelled.meta).sort()).toEqual(['startsAt', 'subjectName']);
      expect(cancelled.email.body).not.toMatch(/Anledning/);
      // Swedish, on the school's clock.
      expect(cancelled.email.subject).toBe('Inställd lektion: Matematik ons 14 okt 10:00');
    });

    it('tells a pupil who was moved onto the lesson for the day that it is cancelled, though the cancellation has taken their move with it', async () => {
      world();
      // Named on the lesson as the decision reads it; not as the notices read it afterwards.
      tx.calendarLesson.findUnique.mockResolvedValue(lessonRow({ participants: [{ studentId: 'moved' }] }));

      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', expected: 'OPEN' }, testUser());

      expect(notifications.recipientsForLessons).toHaveBeenCalledWith(tx, [expect.objectContaining({ participantIds: ['moved'] })]);
    });

    it('SUPERVISED_STUDY removes the absent row, writes the constant note and keeps the old one', async () => {
      world({ note: 'Ta med miniräknare' });
      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUPERVISED_STUDY', expected: 'OPEN' }, testUser());
      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({ where: { calendarLessonId: LESSON, teacherId: A } });
      expect(tx.calendarLesson.update).toHaveBeenCalledWith({ where: { id: LESSON }, data: { note: SUPERVISED_STUDY_NOTE } });
      expect(tx.teacherAbsenceCover.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ decision: 'SUPERVISED_STUDY', previousNote: 'Ta med miniräknare' }),
      });
    });

    it('SUPERVISED_STUDY tells the class, its guardians and the teacher who left, in the decision\'s own transaction — never why', async () => {
      notifications.recipientsForLessons.mockResolvedValue(['pupil', 'parent']);
      world({ teachers: [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }] });
      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUPERVISED_STUDY', expected: 'OPEN' }, testUser());
      // The class used to read it only in the lesson's note.
      expect(notifications.recipientsForLessons).toHaveBeenCalledWith(tx, [
        { subjectId: 'subj', groupIds: ['grp'], participantIds: [] },
      ]);
      expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, {
        schoolId: SCHOOL,
        idempotencyKey: expect.any(String),
        userIds: ['pupil', 'parent', A],
        children: new Map(),
        type: 'LESSON_SUPERVISED_STUDY',
        meta: { subjectName: 'Matematik', startsAt: START.toISOString() },
        email: {
          subject: 'Självstudier: Matematik ons 14 okt 10:00',
          body: 'Matematik ons 14 okt 10:00 blir självstudier under tillsyn.\n\nSe schemat i Rastra Schema.',
        },
      });
    });

    it('CO_TEACHER needs another teacher who is present; an absent co-teacher does not count', async () => {
      world({ teachers: [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }] }, [], [B]);
      expect(await codeOf(cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CO_TEACHER', expected: 'OPEN' }, testUser()))).toBe(
        'CO_TEACHER_MISSING',
      );
      world({ teachers: [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }] });
      await cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CO_TEACHER', expected: 'OPEN' }, testUser());
      expect(tx.teacherAbsenceCover.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ decision: 'CO_TEACHER', removedTeachers: [{ teacherId: A, role: 'LEAD' }] }),
      });
      // The lesson runs as planned with a teacher already on it: no family is told.
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
      expect(notifications.recipientsForLessons).not.toHaveBeenCalled();
    });

    it('SUBSTITUTE needs its substitute; the others take none', async () => {
      world();
      expect(await codeOf(cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUBSTITUTE', expected: 'OPEN' }, testUser()))).toBe(
        'COVER_SUBSTITUTE_REQUIRED',
      );
      expect(
        await codeOf(cover.decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', substituteId: S, expected: 'OPEN' }, testUser())),
      ).toBe('COVER_SUBSTITUTE_REQUIRED');
    });

    it('maps a database refusal to a coded 4xx and logs no row (a CHECK carries reasonId in "Failing row contains")', async () => {
      world();
      const { Prisma } = jest.requireActual('@prisma/client');
      const failing = new Prisma.PrismaClientKnownRequestError('Failing row contains (secret-reason-id)', {
        code: 'P2039',
        clientVersion: 'x',
        meta: { driverAdapterError: { cause: { originalCode: '23514', originalMessage: 'violates check constraint "X_is_sane". Failing row contains (secret-reason-id)' } } },
      });
      tx.teacherAbsenceCover.create.mockRejectedValue(failing);
      const logged: string[] = [];
      for (const level of ['log', 'warn', 'error', 'debug'] as const) {
        jest.spyOn((cover as unknown as { logger: Record<string, (m: string) => void> }).logger, level).mockImplementation((m: string) => {
          logged.push(m);
        });
      }
      const error = await cover
        .decide(LESSON, { absenceId: ABSENCE, kind: 'CANCELLED', expected: 'OPEN' }, testUser())
        .catch((e: unknown) => e);
      expect((error as { getStatus: () => number }).getStatus()).toBe(400);
      expect(JSON.stringify((error as { getResponse: () => unknown }).getResponse())).not.toContain('secret-reason-id');
      expect(logged.join('\n')).not.toContain('secret-reason-id');
    });
  });

  describe('undo', () => {
    it('a SUBSTITUTE decision: the substitute leaves (and is told), the removed rows come back, the decision goes', async () => {
      world({ teachers: [{ teacherId: B, role: 'ASSISTANT' }, { teacherId: S, role: 'SUBSTITUTE' }] }, [
        decision({ removedTeachers: [{ teacherId: A, role: 'LEAD' }] }),
      ]);

      tx.$executeRaw.mockClear();
      // Somebody of them is away: the rows' statements are sent (lockAbsent stops after the locks when there is nobody).
      tx.$executeRaw.mockResolvedValue(1);
      await cover.undo(LESSON, ABSENCE, testUser());

      // The people's per-person locks first, with the ones the undo puts back beside the absent, then their rows (lockAbsent, U14).
      const [people, rows_] = tx.$executeRaw.mock.calls.map(([statement]) => statement as { sql: string; values: unknown[] });
      expect(people!.sql).toContain('UNION SELECT v FROM unnest');
      expect(people!.values).toContainEqual([A]);
      expect(rows_!.sql).toContain('FOR KEY SHARE');
      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({
        where: { calendarLessonId: LESSON, teacherId: S, role: 'SUBSTITUTE' },
      });
      expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledWith({
        data: [{ schoolId: SCHOOL, calendarLessonId: LESSON, teacherId: A, role: 'LEAD' }],
      });
      expect(tx.teacherAbsenceCover.delete).toHaveBeenCalledWith({ where: { id: 'dec-1' } });
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ userIds: [S], type: 'LESSON_COVER_WITHDRAWN' }));
    });

    it('an old-style wipe undone restores the co-teacher too', async () => {
      world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [
        decision({ removedTeachers: [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }] }),
      ]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledWith({
        data: [
          { schoolId: SCHOOL, calendarLessonId: LESSON, teacherId: A, role: 'LEAD' },
          { schoolId: SCHOOL, calendarLessonId: LESSON, teacherId: B, role: 'ASSISTANT' },
        ],
      });
    });

    it('is LIFO per lesson: a decision with a later one on the lesson is COVER_UNDO_ORDER', async () => {
      world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [
        decision(),
        decision({ id: 'dec-2', absenceId: 'other', absentTeacherId: B, decidedAt: new Date('2026-10-13T13:00:00.000Z') }),
      ]);
      expect(await codeOf(cover.undo(LESSON, ABSENCE, testUser()))).toBe('COVER_UNDO_ORDER');
      expect(tx.teacherAbsenceCover.delete).not.toHaveBeenCalled();
    });

    it('never a second LEAD: the decision goes, nobody is put back beside the new one, and the answer names the lesson', async () => {
      world({ teachers: [{ teacherId: T, role: 'LEAD' }] }, [decision({ decision: 'SUPERVISED_STUDY', substituteId: null })]);
      expect(await cover.undo(LESSON, ABSENCE, testUser())).toEqual({ lessonId: LESSON, absenceId: ABSENCE, reassigned: [LESSON] });
      expect(tx.calendarLessonTeacher.createMany).not.toHaveBeenCalled();
      expect(tx.teacherAbsenceCover.delete).toHaveBeenCalledWith({ where: { id: 'dec-1' } });
    });

    /** A lesson of the grundschema that now has `teacherId` and `coTeacherId`, its calendar row being `teachers`. */
    const changedHands = (now: { teacherId: string | null; coTeacherId: string | null }, teachers: Teacher[], removed: Array<{ teacherId: string; role: string }>) => {
      world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachers }, [
        decision({ decision: 'CO_TEACHER', substituteId: null, removedTeachers: removed }),
      ]);
      tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', ...now }]);
    };
    const putOnTheDay = () => tx.calendarLessonTeacher.createMany.mock.calls.flatMap(([args]: [{ data: Array<{ teacherId: string; role: string }> }]) => args.data.map((row) => `${row.teacherId}:${row.role}`));
    const lead = (teacherId: string) => ({ teacherId, role: 'LEAD' as const });
    const co = (teacherId: string) => ({ teacherId, role: 'ASSISTANT' as const });

    it.each([
      ['the same co-teacher comes back, and nothing is said', { teacherId: A, coTeacherId: B }, [lead(A)], [co(B)], [`${B}:ASSISTANT`], false],
      ['the co-teacher has been changed: the day gets the new one', { teacherId: A, coTeacherId: T }, [lead(A)], [co(B)], [`${T}:ASSISTANT`], true],
      ['the new co-teacher is on the day already', { teacherId: A, coTeacherId: T }, [lead(A), co(T)], [co(B)], [], true],
      ['the lesson has no co-teacher any more: nobody gets the day, and nothing is said', { teacherId: A, coTeacherId: null }, [lead(A)], [co(B)], [], false],
      ['one person named for both is nobody beside the lead', { teacherId: A, coTeacherId: A }, [lead(A)], [co(B)], [], false],
      ['the lead has been changed: the day gets the new one', { teacherId: T, coTeacherId: B }, [co(B)], [lead(A)], [`${T}:LEAD`], true],
      ['the lesson has no lead any more, and the one beside holds the day already', { teacherId: null, coTeacherId: B }, [co(B)], [lead(A)], [], false],
      ['the new lead stands beside on the day already: they are put there as its lead, and the one taken off in the role they have now', { teacherId: B, coTeacherId: A }, [co(B)], [lead(A)], [`${B}:LEAD`, `${A}:ASSISTANT`], true],
      ['the one taken off as lead is the co-teacher now, beside another lead on the day: they come back in that role', { teacherId: T, coTeacherId: A }, [lead(T)], [lead(A)], [`${A}:ASSISTANT`], true],
      ['the one taken off as co-teacher is the lead now: they come back in that role, and the new co-teacher with them', { teacherId: A, coTeacherId: T }, [], [co(A)], [`${A}:LEAD`, `${T}:ASSISTANT`], true],
      ['the two have changed places, both taken off: each comes back in the other role', { teacherId: B, coTeacherId: A }, [], [lead(A), co(B)], [`${B}:LEAD`, `${A}:ASSISTANT`], true],
      ['the one taken off has the day as lead already, after a change of places', { teacherId: B, coTeacherId: A }, [lead(B)], [co(B)], [`${A}:ASSISTANT`], true],
      // Nothing gives one day alone a lead or a co-teacher: whoever stands there without the lesson naming them goes, and the one taken off has the place again.
      ['another stands as co-teacher on the day, though the lesson still has the one taken off', { teacherId: A, coTeacherId: B }, [lead(A), co(T)], [co(B)], [`${B}:ASSISTANT`], false],
      ['another stands as lead on the day, though the lesson still has the one taken off', { teacherId: A, coTeacherId: B }, [lead(T)], [lead(A)], [`${A}:LEAD`, `${B}:ASSISTANT`], false],
    ])('%s', async (_case, now, teachers, removed, put, said) => {
      changedHands(now, teachers, removed);
      const answer = await cover.undo(LESSON, ABSENCE, testUser());
      expect(putOnTheDay()).toEqual(put);
      expect(answer.reassigned).toEqual(said ? [LESSON] : undefined);
      expect(tx.teacherAbsenceCover.delete).toHaveBeenCalledWith({ where: { id: 'dec-1' } });
    });

    it('does not put on the day somebody another decision keeps off it, and says nothing of another having it', async () => {
      world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachers: [] }, [
        decision({ id: 'dec-0', absenceId: 'other', absentTeacherId: T, decision: 'SUPERVISED_STUDY', substituteId: null, removedTeachers: [co(T)], decidedAt: new Date('2026-10-13T11:00:00.000Z') }),
        decision({ decision: 'SUPERVISED_STUDY', substituteId: null, removedTeachers: [lead(A)] }),
      ]);
      tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', teacherId: T, coTeacherId: null }]);
      const answer = await cover.undo(LESSON, ABSENCE, testUser());
      expect(putOnTheDay()).toEqual([]);
      expect(answer.reassigned).toBeUndefined();
      expect(answer.untaught).toBeUndefined();
    });

    it('puts whoever has the lesson now on the day also when they teach elsewhere then, and says who (the one put back is refused instead: COVER_UNDO_CLASH)', async () => {
      changedHands({ teacherId: A, coTeacherId: T }, [lead(A)], [co(B)]);
      tx.calendarLesson.findFirst.mockResolvedValue({ id: 'elsewhere' });
      const answer = await cover.undo(LESSON, ABSENCE, testUser());
      expect(putOnTheDay()).toEqual([`${T}:ASSISTANT`]);
      expect(answer.doubleBooked).toEqual([{ lessonId: LESSON, teacherId: T }]);
    });

    it('asks of each who is put on the day, and says nothing when they are free', async () => {
      changedHands({ teacherId: T, coTeacherId: S }, [], [lead(A), co(B)]);
      const answer = await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLesson.findFirst).toHaveBeenCalledTimes(2);
      expect(answer.doubleBooked).toBeUndefined();
    });

    it('says that the lesson has no teacher when nobody is left to have the day', async () => {
      changedHands({ teacherId: null, coTeacherId: null }, [], [lead(A)]);
      const answer = await cover.undo(LESSON, ABSENCE, testUser());
      expect(putOnTheDay()).toEqual([]);
      expect(answer).toEqual({ lessonId: LESSON, absenceId: ABSENCE, untaught: [LESSON] });
    });

    it('takes off the co-teacher who held the day after the lesson had dropped them, when its lead comes back', async () => {
      changedHands({ teacherId: A, coTeacherId: null }, [co(B)], [lead(A)]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(putOnTheDay()).toEqual([`${A}:LEAD`]);
      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({ where: { calendarLessonId: LESSON, teacherId: { in: [B] } } });
    });

    it('takes them off also when the lesson has given the day its lead since', async () => {
      changedHands({ teacherId: T, coTeacherId: null }, [lead(T), co(B)], [lead(A)]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(putOnTheDay()).toEqual([]);
      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({ where: { calendarLessonId: LESSON, teacherId: { in: [B] } } });
    });

    it('leaves them while another decision holds a lead off the day', async () => {
      world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachers: [lead(T), co(B)] }, [
        decision({ id: 'dec-0', absenceId: 'other', absentTeacherId: S, decision: 'SUPERVISED_STUDY', substituteId: null, removedTeachers: [lead(S)], decidedAt: new Date('2026-10-01T00:00:00.000Z') }),
        decision({ decision: 'CO_TEACHER', substituteId: null, removedTeachers: [lead(A)], decidedAt: new Date('2026-10-02T00:00:00.000Z') }),
      ]);
      tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', teacherId: T, coTeacherId: null }]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
    });

    it('leaves the co-teacher the lesson still has', async () => {
      changedHands({ teacherId: A, coTeacherId: B }, [co(B)], [lead(A)]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(putOnTheDay()).toEqual([`${A}:LEAD`]);
      expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
    });

    it('does not tell a vikarie that the cover is withdrawn when they have the day anyway, the lesson being theirs since', async () => {
      world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [decision({ removedTeachers: [lead(A)] })]);
      tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', teacherId: S, coTeacherId: null }]);
      await cover.undo(LESSON, ABSENCE, testUser());
      // The vikarie's row goes first, and they are put on the day as its lead: without that order the day was left with nobody.
      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({ where: { calendarLessonId: LESSON, teacherId: S, role: 'SUBSTITUTE' } });
      expect(putOnTheDay()).toEqual([`${S}:LEAD`]);
      expect(notifications.notifyUsers.mock.calls.map(([, arg]) => (arg as { type: string }).type)).not.toContain('LESSON_COVER_WITHDRAWN');
    });

    it('leaves out somebody who has left the school since, on a lesson that keeps no teachers', async () => {
      world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [decision({ removedTeachers: [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }] })]);
      tx.user.findMany.mockResolvedValue([{ id: A }]);
      tx.calendarLessonTeacher.createMany.mockClear();
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledWith({ data: [{ schoolId: SCHOOL, calendarLessonId: LESSON, teacherId: A, role: 'LEAD' }] });
    });

    it('puts a removed vikarie back as they were, whoever has the lesson now', async () => {
      changedHands({ teacherId: T, coTeacherId: null }, [], [{ teacherId: S, role: 'SUBSTITUTE' }]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(putOnTheDay()).toEqual([`${S}:SUBSTITUTE`]);
    });

    it('asks the published lesson in Utkast, not the draft', async () => {
      world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachers: [lead(A)] }, [
        decision({ decision: 'CO_TEACHER', substituteId: null, removedTeachers: [co(B)] }),
      ]);
      tx.$queryRaw.mockImplementation((statement: { strings?: string[]; sql?: string }) => {
        const sql = statement.sql ?? (statement.strings ?? []).join('?');
        if (sql.includes('app.enter_grundschema_write') || sql.includes('app.school_publish_mode')) return Promise.resolve([{ mode: 'DRAFT' }]);
        if (sql.includes('app.publication_snapshot_ranges')) {
          return Promise.resolve([{ id: 'p1', publishedAt: new Date('2026-08-01T00:00:00.000Z'), validFrom: new Date('2026-08-17T00:00:00.000Z'), validTo: new Date('2027-06-11T00:00:00.000Z') }]);
        }
        return Promise.resolve([]);
      });
      tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', teacherId: A, coTeacherId: 'the-draft-says' }]);
      tx.publishedLesson.findMany.mockResolvedValue([{ masterLessonId: 'm1', teacherId: A, coTeacherId: T }]);
      // The snapshot has no key to its teachers: they are asked for, and somebody gone would be nobody (published-templates.ts).
      tx.user.findMany.mockResolvedValue([{ id: A }, { id: T }]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(putOnTheDay()).toEqual([`${T}:ASSISTANT`]);
    });

    it('an exam or activity lesson holds several co-teachers: the one taken off comes back beside the others', async () => {
      world({ masterLessonId: null, teachers: [{ teacherId: S, role: 'ASSISTANT' }] }, [
        decision({ decision: 'CO_TEACHER', substituteId: null, removedTeachers: [{ teacherId: B, role: 'ASSISTANT' }] }),
      ]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledWith({
        data: [{ schoolId: SCHOOL, calendarLessonId: LESSON, teacherId: B, role: 'ASSISTANT' }],
      });
    });

    it('never a teacher who now teaches elsewhere then: COVER_UNDO_CLASH', async () => {
      world({ teachers: [] }, [decision({ decision: 'CO_TEACHER', substituteId: null })]);
      tx.calendarLesson.findFirst.mockResolvedValue({ id: 'elsewhere' });
      expect(await codeOf(cover.undo(LESSON, ABSENCE, testUser()))).toBe('COVER_UNDO_CLASH');
    });

    it('a substitute shared by two decisions stays until the last of them is undone', async () => {
      world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [
        decision({ id: 'dec-0', absenceId: 'abs-b', absentTeacherId: B, removedTeachers: [{ teacherId: B, role: 'ASSISTANT' }], decidedAt: new Date('2026-10-13T11:00:00.000Z') }),
        decision(),
      ]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
      expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledWith({
        data: [{ schoolId: SCHOOL, calendarLessonId: LESSON, teacherId: A, role: 'LEAD' }],
      });
    });

    it('CANCELLED reinstates only its own cancellation; SUPERVISED_STUDY gives the note back only if it is still the constant', async () => {
      world({ status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE', teachers: [{ teacherId: A, role: 'LEAD' }] }, [
        decision({ decision: 'CANCELLED', removedTeachers: [], substituteId: null }),
      ]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLesson.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'SCHEDULED', cancelCause: null } }));

      tx.calendarLesson.update.mockClear();
      world({ status: 'CANCELLED', cancelCause: 'EVENT', teachers: [{ teacherId: A, role: 'LEAD' }] }, [
        decision({ decision: 'CANCELLED', removedTeachers: [], substituteId: null }),
      ]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLesson.update).not.toHaveBeenCalled();

      world({ note: SUPERVISED_STUDY_NOTE, teachers: [] }, [decision({ decision: 'SUPERVISED_STUDY', substituteId: null, previousNote: 'Gammal' })]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLesson.update).toHaveBeenCalledWith({ where: { id: LESSON }, data: { note: 'Gammal' } });
    });

    describe('a pass that kept its lesson’s teachers, and one a class teacher has moved', () => {
      /** A vikarie S put in for the lead A, on a pass that kept A with B beside; the lesson as it is now. */
      const kept = (now: Record<string, unknown>, pass: Record<string, unknown> = {}, teachers: Teacher[] = [{ teacherId: S, role: 'SUBSTITUTE' }]) => {
        world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachersWhenLeft: { lead: A, co: B }, teachers, ...pass }, [decision()]);
        tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', ...now }]);
        tx.user.findMany.mockResolvedValue([{ id: A }]);
      };
      const putOn = () => tx.calendarLessonTeacher.createMany.mock.calls.flatMap(([args]: [{ data: Array<{ teacherId: string; role: string }> }]) => args.data.map((row) => `${row.teacherId}:${row.role}`));
      const writesOfKept = () => tx.$executeRaw.mock.calls.map(([statement]) => (statement as { sql?: string }).sql ?? '').filter((sql) => sql.includes('"teachersWhenLeft"'));
      const forgotten = () => writesOfKept().some((sql) => sql.includes('"teachersWhenLeft" = NULL'));

      it('gets the lesson’s two with the last decision, and forgets what it kept', async () => {
        kept({ teacherId: T, coTeacherId: null });
        const answer = await cover.undo(LESSON, ABSENCE, testUser());
        expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({ where: { calendarLessonId: LESSON, teacherId: { in: [S] } } });
        expect(putOn()).toEqual([`${T}:LEAD`]);
        expect(forgotten()).toBe(true);
        expect(answer.reassigned).toEqual([LESSON]);
      });

      it('gets them also while it stays cancelled, and keeps them', async () => {
        kept({ teacherId: T, coTeacherId: null }, { status: 'CANCELLED', cancelCause: 'EVENT' });
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(putOn()).toEqual([`${T}:LEAD`]);
        expect(forgotten()).toBe(false);
        expect(writesOfKept()).toHaveLength(1);
      });

      it.each([
        ['has a register', {}, { teacherId: T, coTeacherId: null }, 1],
        ['lies on a date before its lesson begins', {}, { teacherId: T, coTeacherId: null, startDate: new Date('2026-11-02T00:00:00.000Z'), endDate: null }, 0],
        ['lies on a date after its lesson has ended', {}, { teacherId: T, coTeacherId: null, startDate: null, endDate: new Date('2026-10-13T00:00:00.000Z') }, 0],
      ])('gets back exactly whom the decision took off when it %s', async (_case, pass, now, records) => {
        kept(now, pass);
        tx.attendanceRecord.count.mockResolvedValue(records);
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(putOn()).toEqual([`${A}:LEAD`]);
      });

      it('follows its lesson on its first and its last date', async () => {
        kept({ teacherId: T, coTeacherId: null, startDate: new Date('2026-10-14T00:00:00.000Z'), endDate: new Date('2026-10-14T00:00:00.000Z') });
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(putOn()).toEqual([`${T}:LEAD`]);
      });

      it.each([
        ['has a register', 1, {}],
        ['has begun', 0, { startsAt: new Date(NOW.getTime() - 60_000) }],
        ['lies outside its lesson’s dates', 0, {}],
      ])('that kept nothing is left with who stands on it when it %s', async (what, records, pass) => {
        world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachers: [{ teacherId: T, role: 'LEAD' }], ...pass }, [decision({ decision: 'SUPERVISED_STUDY', substituteId: null })]);
        const dates = what.startsWith('lies') ? { startDate: null, endDate: new Date('2026-10-13T00:00:00.000Z') } : {};
        tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', teacherId: A, coTeacherId: null, ...dates }]);
        tx.attendanceRecord.count.mockResolvedValue(records);
        const answer = await cover.undo(LESSON, ABSENCE, testUser());
        expect(putOn()).toEqual([]);
        expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
        expect(answer.reassigned).toEqual([LESSON]);
      });

      it('that kept nothing refuses to put back with the last decision somebody who teaches elsewhere then', async () => {
        world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachers: [] }, [decision({ decision: 'SUPERVISED_STUDY', substituteId: null })]);
        tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', teacherId: A, coTeacherId: null }]);
        tx.calendarLesson.findFirst.mockResolvedValue({ id: 'elsewhere' });
        expect(await codeOf(cover.undo(LESSON, ABSENCE, testUser()))).toBe('COVER_UNDO_CLASH');
      });

      it.each([
        ['kept its lesson’s teachers', { teachersWhenLeft: { lead: A, co: B } }],
        ['kept nothing', {}],
      ])('says that the lesson has no teacher when the undo of a cancellation empties a pass that %s (the third review, N1)', async (_case, pass) => {
        const teachers = [{ teacherId: A, role: 'LEAD' }, { teacherId: B, role: 'ASSISTANT' }];
        world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE', teachers, ...pass }, [
          decision({ decision: 'CANCELLED', substituteId: null, removedTeachers: [] }),
        ]);
        tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', teacherId: null, coTeacherId: null }]);
        tx.user.findMany.mockResolvedValue([]);
        const answer = await cover.undo(LESSON, ABSENCE, testUser());
        expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({ where: { calendarLessonId: LESSON, teacherId: { in: expect.arrayContaining([A, B]) } } });
        expect(answer.untaught).toEqual([LESSON]);
      });

      it('that kept nothing has its stranger taken off with the last decision, and says that nobody has it when the lesson names nobody', async () => {
        world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachers: [{ teacherId: T, role: 'LEAD' }] }, [decision({ decision: 'SUPERVISED_STUDY', substituteId: null })]);
        tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', teacherId: null, coTeacherId: null }]);
        const answer = await cover.undo(LESSON, ABSENCE, testUser());
        expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({ where: { calendarLessonId: LESSON, teacherId: { in: [T] } } });
        expect(answer.untaught).toEqual([LESSON]);
      });
    });

    describe('what the class is told', () => {
      const classNotices = () =>
        notifications.notifyUsers.mock.calls.map(([, arg]) => arg).filter((arg) => arg.type !== 'LESSON_COVER_WITHDRAWN');

      beforeEach(() => notifications.recipientsForLessons.mockResolvedValue(['pupil', 'parent']));

      it('an undone SUBSTITUTE: the lesson goes ahead as planned, to the class and the teacher it puts back', async () => {
        world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [decision()]);
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(classNotices()).toEqual([
          {
            schoolId: SCHOOL,
            idempotencyKey: expect.any(String),
            userIds: ['pupil', 'parent', A],
            children: new Map(),
            type: 'LESSON_REINSTATED',
            meta: { subjectName: 'Matematik', startsAt: START.toISOString() },
            email: {
              subject: 'Lektionen blir av: Matematik ons 14 okt 10:00',
              body: 'Matematik ons 14 okt 10:00 blir av som planerat.\n\nSe schemat i Rastra Schema.',
            },
          },
        ]);
      });

      it('an undone CANCELLED that reinstates tells the class and the lesson’s teachers; one an avbokning holds says nothing', async () => {
        world({ status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE', teachers: [{ teacherId: A, role: 'LEAD' }] }, [
          decision({ decision: 'CANCELLED', removedTeachers: [], substituteId: null }),
        ]);
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(classNotices()).toEqual([expect.objectContaining({ type: 'LESSON_REINSTATED', userIds: ['pupil', 'parent', A] })]);

        notifications.notifyUsers.mockClear();
        world({ status: 'CANCELLED', cancelCause: 'EVENT', teachers: [{ teacherId: A, role: 'LEAD' }] }, [
          decision({ decision: 'CANCELLED', removedTeachers: [], substituteId: null }),
        ]);
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(classNotices()).toEqual([]);
      });

      it('an undone SUPERVISED_STUDY tells the class; an undone CO_TEACHER tells nobody, as the decision told nobody', async () => {
        world({ note: SUPERVISED_STUDY_NOTE, teachers: [] }, [decision({ decision: 'SUPERVISED_STUDY', substituteId: null })]);
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(classNotices()).toEqual([expect.objectContaining({ type: 'LESSON_REINSTATED', userIds: ['pupil', 'parent', A] })]);

        notifications.notifyUsers.mockClear();
        world({ teachers: [{ teacherId: B, role: 'ASSISTANT' }] }, [decision({ decision: 'CO_TEACHER', substituteId: null })]);
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(classNotices()).toEqual([]);
      });

      it('says nothing while another decision the class was told about still stands on the lesson', async () => {
        world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [
          decision({ id: 'dec-0', absenceId: 'abs-b', absentTeacherId: B, removedTeachers: [{ teacherId: B, role: 'ASSISTANT' }], decidedAt: new Date('2026-10-13T11:00:00.000Z') }),
          decision(),
        ]);
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(classNotices()).toEqual([]);

        // A co-teacher decision beside it was never told, so it does not hold the notice back.
        notifications.notifyUsers.mockClear();
        world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [
          decision({ id: 'dec-0', absenceId: 'abs-b', absentTeacherId: B, decision: 'CO_TEACHER', substituteId: null, removedTeachers: [{ teacherId: B, role: 'ASSISTANT' }], decidedAt: new Date('2026-10-13T11:00:00.000Z') }),
          decision(),
        ]);
        await cover.undo(LESSON, ABSENCE, testUser());
        expect(classNotices()).toEqual([expect.objectContaining({ type: 'LESSON_REINSTATED' })]);
      });
    });

    it('404 COVER_NO_DECISION without one; COVER_LESSON_HELD once the lesson has ended', async () => {
      world({}, []);
      expect(await codeOf(cover.undo(LESSON, ABSENCE, testUser()))).toBe('COVER_NO_DECISION');
      world({ endsAt: new Date('2026-10-14T05:00:00.000Z'), startsAt: new Date('2026-10-14T04:00:00.000Z') }, [decision()]);
      expect(await codeOf(cover.undo(LESSON, ABSENCE, testUser()))).toBe('COVER_LESSON_HELD');
    });
  });

  describe('bulk', () => {
    it.each([
      ['the lesson they were moved from first', [LESSON, LESSON_B], false],
      ['the lesson they were moved to first', [LESSON_B, LESSON], true],
    ])('tells a pupil moved for the day of the lesson they were moved to as deciding one at a time does: %s', async (_order, ids, named) => {
      world();
      tx.calendarLesson.updateMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) => Promise.resolve({ count: where.id.in.length }));
      tx.teacherAbsence.findMany.mockImplementation(({ where }: { where?: { id?: unknown } }) =>
        Promise.resolve(
          where?.id ? [{ id: ABSENCE, userId: A, startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-14T22:00:00.000Z'), status: 'ACTIVE' }] : [],
        ),
      );
      // The decisions read the move's row on the second lesson; the notices, after the cancellations, read it gone.
      tx.calendarLesson.findMany.mockResolvedValueOnce([lessonRow(), lessonRow({ id: LESSON_B, participants: [{ studentId: 'moved' }] })]);
      tx.lessonPupilMove.findMany.mockResolvedValue([{ studentId: 'moved', fromLessonId: LESSON, toLessonId: LESSON_B }]);

      await cover.bulk({ action: 'CANCELLED', items: ids.map((lessonId) => ({ lessonId, absenceId: ABSENCE, expected: 'OPEN' as const })) }, testUser());

      const told = notifications.recipientsForLessons.mock.calls.flatMap(([, lessons]) => (lessons as Array<{ participantIds?: string[] }>).flatMap((lesson) => lesson.participantIds ?? []));
      expect(told).toEqual(named ? ['moved'] : []);
    });

    it('is all or nothing: the second item’s refusal names its lesson, and nobody is told anything', async () => {
      world();
      // The second lesson is over. A bulk reads its lessons and its absences as sets.
      tx.calendarLesson.findMany.mockResolvedValue([
        lessonRow(),
        lessonRow({ id: LESSON_B, startsAt: new Date('2026-10-14T04:00:00.000Z'), endsAt: new Date('2026-10-14T05:00:00.000Z') }),
      ]);
      tx.teacherAbsence.findMany.mockImplementation(({ where }: { where?: { id?: unknown } }) =>
        Promise.resolve(
          where?.id ? [{ id: ABSENCE, userId: A, startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-14T22:00:00.000Z'), status: 'ACTIVE' }] : [],
        ),
      );
      const error = await cover
        .bulk(
          {
            action: 'CANCELLED',
            items: [
              { lessonId: LESSON, absenceId: ABSENCE, expected: 'OPEN' },
              { lessonId: LESSON_B, absenceId: ABSENCE, expected: 'OPEN' },
            ],
          },
          testUser(),
        )
        .catch((e: unknown) => e);
      expect((error as { getResponse: () => unknown }).getResponse()).toMatchObject({ code: 'COVER_LESSON_HELD', params: { lessonId: LESSON_B } });
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
      expect(realtime.notifyCoverBoardChanged).not.toHaveBeenCalled();
    });

    it('an Ångra says the Monday of the lesson’s week (D9)', async () => {
      world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [decision()]);
      const tell = jest.spyOn(cover, 'tellWithin');
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tell.mock.calls[0]![2].undoneWeeks).toEqual({ [LESSON]: '2026-10-12' });
    });

    it.each([
      ['an Ångra (D9)', { undoneWeeks: {} }, [['LESSON_SUBSTITUTE', 2], ['LESSON_COVER_WITHDRAWN', 2]]],
      ['a press by week (G5c)', { byWeek: true }, [['LESSON_SUBSTITUTE', 2], ['LESSON_COVER_WITHDRAWN', 1], ['LESSON_COVER_WITHDRAWN', 1]]],
    ])('tells by week what %s tells by week', async (_name, flags, expected) => {
      world();
      const notices = [
        { kind: 'COVER', userId: S, lessonId: LESSON },
        { kind: 'COVER', userId: S, lessonId: LESSON_B },
        { kind: 'WITHDRAWN', userId: T, lessonId: LESSON },
        { kind: 'WITHDRAWN', userId: T, lessonId: LESSON_B },
      ];
      await (cover as unknown as { tellIn: (...args: unknown[]) => Promise<void> }).tellIn(tx, testUser(), { ...emptyEffects(), notices, ...flags }, 'key', false);
      expect(notifications.notifyUsers.mock.calls.map(([, notice]) => [notice.type, (notice.meta as { lessonCount?: number }).lessonCount ?? 1])).toEqual(expected);
    });

    it('UNDO takes the decisions on one lesson newest first, whatever order the board sent them in', async () => {
      const ABSENCE_B = '56565656-5656-4565-8565-565656565656';
      world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] });
      // A covered by S at 06:00, then B's "the co-teacher holds" at 06:30.
      let rows = [
        decision({ id: 'dec-a', decidedAt: new Date('2026-10-14T04:00:00.000Z') }),
        decision({
          id: 'dec-b',
          absenceId: ABSENCE_B,
          absentTeacherId: B,
          removedTeachers: [{ teacherId: B, role: 'ASSISTANT' }],
          decision: 'CO_TEACHER',
          substituteId: null,
          decidedAt: new Date('2026-10-14T04:30:00.000Z'),
        }),
      ];
      tx.teacherAbsenceCover.findMany.mockImplementation(() => Promise.resolve(rows));
      tx.teacherAbsenceCover.deleteMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) => {
        rows = rows.filter((row) => !where.id.in.includes(row.id));
        return Promise.resolve({ count: where.id.in.length });
      });

      await expect(
        cover.bulk(
          {
            action: 'UNDO',
            items: [
              { lessonId: LESSON, absenceId: ABSENCE, expected: 'COVERED' },
              { lessonId: LESSON, absenceId: ABSENCE_B, expected: 'HANDLED' },
            ],
          },
          testUser(),
        ),
      ).resolves.toEqual({ done: 2 });
      // One undo of a lesson at a time: the second is read after the first is written.
      expect(tx.teacherAbsenceCover.deleteMany.mock.calls.map(([arg]) => arg.where.id.in)).toEqual([['dec-b'], ['dec-a']]);
      expect(rows).toEqual([]);
    });

    /** Two lessons at the same hour, each its own row, decided for the one absence. */
    const twoDecided = (rows: Record<string, Record<string, unknown>>, decisions: Record<string, unknown>[]) => {
      world({}, decisions);
      tx.calendarLesson.findMany.mockImplementation(({ where }: { where?: { id?: { in?: string[] } } }) =>
        Promise.resolve((where?.id?.in ?? []).map((id) => lessonRow({ id, ...rows[id] }))),
      );
      tx.attendanceRecord.groupBy.mockResolvedValue([]);
      tx.teacherAbsenceCover.deleteMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) => Promise.resolve({ count: where.id.in.length }));
      tx.calendarLesson.updateMany.mockImplementation(({ where }: { where: { id: { in: string[] } } }) => Promise.resolve({ count: where.id.in.length }));
    };
    const undoBoth = (expected: 'CANCELLED' | 'HANDLED') =>
      cover.bulk(
        {
          action: 'UNDO',
          items: [
            { lessonId: LESSON, absenceId: ABSENCE, expected },
            { lessonId: LESSON_B, absenceId: ABSENCE, expected: 'HANDLED' },
          ],
        },
        testUser(),
      );

    it('UNDO of several lessons writes what it takes back as sets', async () => {
      twoDecided(
        {
          [LESSON]: { status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE' },
          [LESSON_B]: { note: SUPERVISED_STUDY_NOTE, teachers: [], startsAt: new Date('2026-10-14T10:00:00.000Z'), endsAt: new Date('2026-10-14T11:00:00.000Z') },
        },
        [
          decision({ id: 'dec-1', decision: 'CANCELLED', substituteId: null, removedTeachers: [] }),
          decision({ id: 'dec-2', calendarLessonId: LESSON_B, decision: 'SUPERVISED_STUDY', substituteId: null, previousNote: 'Ta med miniräknare' }),
        ],
      );
      tx.user.findMany.mockResolvedValue([{ id: A }]);
      const raw: Array<{ sql: string; values: unknown[] }> = [];
      tx.$executeRaw.mockImplementation((sql: { sql?: string; values?: unknown[] }) => {
        raw.push({ sql: sql.sql ?? '', values: sql.values ?? [] });
        return Promise.resolve(1);
      });

      await expect(undoBoth('CANCELLED')).resolves.toEqual({ done: 2 });

      expect(tx.calendarLesson.updateMany.mock.calls.map(([arg]) => arg)).toEqual([{ where: { id: { in: [LESSON] } }, data: { status: 'SCHEDULED', cancelCause: null } }]);
      const notes = raw.filter((statement) => statement.sql.includes('SET "note"'));
      expect(notes).toHaveLength(1);
      expect(notes[0]!.values).toEqual([expect.any(String), [LESSON_B], ['Ta med miniräknare']]);
      expect(tx.calendarLessonTeacher.createMany.mock.calls.map(([arg]) => arg.data)).toEqual([[{ schoolId: SCHOOL, calendarLessonId: LESSON_B, teacherId: A, role: 'LEAD' }]]);
      expect(tx.teacherAbsenceCover.deleteMany.mock.calls.map(([arg]) => arg.where.id.in)).toEqual([['dec-1', 'dec-2']]);
      expect(tx.calendarLesson.update).not.toHaveBeenCalled();
      expect(tx.teacherAbsenceCover.delete).not.toHaveBeenCalled();
    });

    it('UNDO judges a row against what the rows before it put back, and a refusal writes nothing', async () => {
      // The same hour, and the same teacher was taken off both: the second cannot have them back.
      twoDecided({ [LESSON]: { teachers: [] }, [LESSON_B]: { teachers: [] } }, [
        decision({ id: 'dec-1', decision: 'SUPERVISED_STUDY', substituteId: null }),
        decision({ id: 'dec-2', calendarLessonId: LESSON_B, decision: 'SUPERVISED_STUDY', substituteId: null }),
      ]);
      tx.user.findMany.mockResolvedValue([{ id: A }]);

      const error = await undoBoth('HANDLED').then(() => null, (e: unknown) => (e as { getResponse: () => { code: string; lessonId?: string } }).getResponse());

      expect(error).toMatchObject({ code: 'COVER_UNDO_CLASH', params: { lessonId: LESSON_B } });
      expect(tx.calendarLessonTeacher.createMany).not.toHaveBeenCalled();
      expect(tx.teacherAbsenceCover.deleteMany).not.toHaveBeenCalled();
    });

    it('UNDO that puts a vikarie back on a pass that kept nothing asks what it keeps before the vikarie’s row is written', async () => {
      // Decided before passes kept their teachers: the vikarie was taken off for självstudier and nothing was kept (held-passes.ts).
      twoDecided({ [LESSON]: { teachers: [], note: SUPERVISED_STUDY_NOTE } }, [
        decision({ decision: 'SUPERVISED_STUDY', absentTeacherId: S, removedTeachers: [{ teacherId: S, role: 'SUBSTITUTE' }], substituteId: null }),
      ]);
      tx.user.findMany.mockResolvedValue([{ id: S }]);

      await cover.bulk({ action: 'UNDO', items: [{ lessonId: LESSON, absenceId: ABSENCE, expected: 'HANDLED' }] }, testUser());

      const asked = tx.$queryRaw.mock.calls.findIndex(([statement]) => ((statement as { sql?: string }).sql ?? '').includes('app.school_publish_mode'));
      expect(asked).toBeGreaterThanOrEqual(0);
      expect(tx.calendarLessonTeacher.createMany).toHaveBeenCalledTimes(1);
      // The question is of a pass without a vikarie's row: asked after it, no pass would answer.
      expect(tx.$queryRaw.mock.invocationCallOrder[asked]!).toBeLessThan(tx.calendarLessonTeacher.createMany.mock.invocationCallOrder[0]!);
    });

    it('locks every lesson, then every person an UNDO could restore, each in id order, before the first item', async () => {
      world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [
        decision({ removedTeachers: [{ teacherId: B, role: 'ASSISTANT' }, { teacherId: A, role: 'LEAD' }] }),
      ]);
      const locks: string[] = [];
      const putBack: unknown[] = [];
      tx.$executeRaw = jest.fn().mockImplementation((sql: { sql: string; values: unknown[] }) => {
        const kind = sql.sql.includes('UNION SELECT v FROM unnest') ? 'people' : sql.sql.includes('FOR KEY SHARE') ? 'absent' : sql.sql.includes('FOR UPDATE') ? 'lesson' : sql.sql.includes("'day-move:'") ? 'day' : 'teacher';
        if (kind === 'people') putBack.push(...sql.values);
        locks.push(kind === 'people' || kind === 'absent' ? kind : `${kind}:${String(sql.values[0])}`);
        return Promise.resolve(1);
      });
      await cover.bulk(
        {
          action: 'UNDO',
          items: [{ lessonId: LESSON, absenceId: ABSENCE, expected: 'COVERED' }],
        },
        testUser(),
      ).catch(() => undefined);
      expect(locks.slice(0, 6)).toEqual(['people', 'absent', 'absent', `lesson:${LESSON}`, `teacher:${A}`, `teacher:${B}`]);
      // Then the days an undo of a cancellation could reinstate on, all of the batch's at once (day-lock.ts).
      expect(locks[6]).toBe(`day:${LESSON}`);
      // Both who may be put back are in the people's one statement.
      expect(putBack).toContainEqual([B, A]);
    });
  });

  describe('a vikarie, and a teacher put back, who is at another school then', () => {
    it('whom a later step of the same write took off again is not among those put back', () => {
      const at = (teacherId: string, lessonId?: string) => ({ teacherId, lessonId, date: '2026-10-14', startsAt: START, endsAt: END });
      const all = emptyEffects();
      // The newest decision first: it puts the first vikarie back. The older one then takes them off, and a pass' owner stays.
      merge(all, { ...emptyEffects(), restored: [at(S, LESSON), at(S)], takenOff: [] });
      merge(all, { ...emptyEffects(), restored: [at(A, LESSON)], takenOff: [`${LESSON} ${S}`] });
      expect(all.restored).toEqual([at(S), at(A, LESSON)]);
    });

    const elsewhereQuery = (statement: unknown) => ((statement as { strings?: string[] }).strings ?? []).join('?').includes('app.shared_teacher_day(d)');
    // 10:00–11:00 in Stockholm, the lesson's own time.
    const there = (teacher_id: string) => ({
      date: '2026-10-14',
      teacher_id,
      school: 'Skola h',
      start_time: new Date('1970-01-01T10:00:00.000Z'),
      end_time: new Date('1970-01-01T11:00:00.000Z'),
      travel_minutes: null,
    });
    const covered = (sharesTeachers: boolean) => ({
      absenceId: ABSENCE,
      absentTeacherId: A,
      lessonId: LESSON,
      isLive: false,
      decisionId: 'dec-1',
      decision: 'SUBSTITUTE',
      decidedAt: NOW,
      removedTeachers: [{ teacherId: A, role: 'LEAD' }],
      date: '2026-10-14',
      startsAt: START,
      endsAt: END,
      subjectId: 'subj',
      studentGroupId: 'grp',
      roomId: null,
      lessonStatus: 'SCHEDULED',
      cancelCause: null,
      absenceStartsAt: new Date('2026-10-13T22:00:00.000Z'),
      absenceEndsAt: new Date('2026-10-14T22:00:00.000Z'),
      absenceStatus: 'ACTIVE',
      teachers: [{ teacherId: S, role: 'SUBSTITUTE' }],
      extraGroupIds: [],
      coveringSubstituteIds: [S],
      sharesTeachers,
    });
    const boardOf = (sharesTeachers: boolean, answer: () => Promise<unknown[]>) => {
      tx.$queryRaw.mockImplementation((statement: unknown) => {
        if (elsewhereQuery(statement)) return answer();
        return Promise.resolve(noteQuery(statement) ? [] : [covered(sharesTeachers)]);
      });
      return cover.board('2026-10-14', '2026-10-14', testUser());
    };

    it('the board says it on the row, asked in a transaction of its own with a time limit', async () => {
      const board = await boardOf(true, () => Promise.resolve([there(S)]));
      expect(board.items[0]!.elsewhere).toEqual([{ teacherId: S, schools: 'Skola h' }]);
      expect(board).not.toHaveProperty('elsewhereUnread');
      expect(prisma.withRls).toHaveBeenCalledTimes(2);
      expect(prisma.withRls.mock.calls[1]![2]).toEqual({ timeoutMs: 5_000 });
    });

    it('a school that has marked no teacher is asked nothing', async () => {
      const board = await boardOf(false, () => Promise.resolve([there(S)]));
      expect(board.items[0]).not.toHaveProperty('elsewhere');
      expect(tx.$queryRaw.mock.calls.some(([statement]) => elsewhereQuery(statement))).toBe(false);
      expect(prisma.withRls).toHaveBeenCalledTimes(1);
    });

    it('every pair of the lesson says it, also one that has no vikarie of its own: the pair whose absent teacher the vikarie is', async () => {
      // coveringSubstituteIds leaves out a pair's own absent teacher (cover-board.ts), so the two pairs of one lesson can differ.
      const own = { ...covered(true), absentTeacherId: S, absenceId: 'abs-s', decisionId: null, decision: null, decidedAt: null, removedTeachers: null, coveringSubstituteIds: [] };
      tx.$queryRaw.mockImplementation((statement: unknown) => {
        if (elsewhereQuery(statement)) return Promise.resolve([there(S)]);
        return Promise.resolve(noteQuery(statement) ? [] : [covered(true), own]);
      });
      const board = await cover.board('2026-10-14', '2026-10-14', testUser());
      expect(board.items.map((item) => [item.substituteId, item.elsewhere])).toEqual([
        [S, [{ teacherId: S, schools: 'Skola h' }]],
        [null, [{ teacherId: S, schools: 'Skola h' }]],
      ]);
    });

    it('a window with rastvaktspass and no lesson has no row to say whether the school shares anybody, and asks', async () => {
      const at = (clock: string) => new Date(`2026-10-14T${clock}:00.000Z`);
      tx.$queryRaw.mockImplementation((statement: unknown) => (elsewhereQuery(statement) ? Promise.resolve([there(S)]) : Promise.resolve([])));
      tx.teacherAbsence.findMany.mockImplementation((args: { where?: { userId?: unknown } }) =>
        // Not the vikarie's own absences: S is here.
        Promise.resolve(args.where?.userId ? [] : [{ id: ABSENCE, userId: B, startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-14T22:00:00.000Z') }]),
      );
      tx.supervisionCover.findMany.mockResolvedValue([
        { id: 'sc-1', shiftId: 'shift', date: new Date('2026-10-14T00:00:00Z'), areaId: 'area', startsAt: at('08:00'), endsAt: at('08:20'), absenceId: ABSENCE, absentTeacherId: B, decision: 'SUBSTITUTE', substituteId: S, decidedAt: NOW },
      ]);
      tx.supervisionShift.findMany.mockResolvedValue([
        { id: 'shift', academicYearId: 'year', areaId: 'area', userId: B, dayOfWeek: 3, startTime: new Date('1970-01-01T10:00:00Z'), endTime: new Date('1970-01-01T10:20:00Z'), validFrom: null, validTo: null },
      ]);
      tx.supervisionArea.findMany.mockResolvedValue([{ id: 'area', name: 'Skolgården', siteId: null, minGradeLevel: null, maxGradeLevel: null }]);
      tx.academicYear.findMany.mockResolvedValue([{ id: 'year', startDate: new Date('2026-08-17T00:00:00Z'), endDate: new Date('2027-06-11T00:00:00Z'), gradeNumbering: 'NIOARIG' }]);
      tx.user.findMany.mockResolvedValue([{ id: S, role: 'TEACHER', isActive: true }]);
      const board = await cover.board('2026-10-14', '2026-10-14', testUser());
      expect(board.items).toEqual([]);
      expect(board.supervision[0]!.elsewhere).toEqual([{ teacherId: S, schools: 'Skola h' }]);
    });

    it('the board opens when the other school cannot be read, and says that it could not', async () => {
      const board = await boardOf(true, () => Promise.reject(new Error('canceling statement due to statement timeout')));
      expect(board.summary).toEqual({ open: 0, covered: 1, cancelled: 0, handled: 0, passedOpen: 0 });
      expect(board.items[0]).not.toHaveProperty('elsewhere');
      expect(board.elsewhereUnread).toBe(true);
    });

    const undone = (answer: () => Promise<unknown[]>) => {
      world({ teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [decision()]);
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: A }]);
      tx.$queryRaw.mockImplementation((statement: unknown) => (elsewhereQuery(statement) ? answer() : Promise.resolve([])));
      return cover.undo(LESSON, ABSENCE, testUser());
    };

    it('an undo says whom it put back who is at another school then, having undone', async () => {
      const answer = await undone(() => Promise.resolve([there(A)]));
      expect(answer).toEqual({ lessonId: LESSON, absenceId: ABSENCE, restoredElsewhere: expect.objectContaining({ schools: 'Skola h', times: 1, timezone: 'Europe/Stockholm' }) });
      expect(tx.teacherAbsenceCover.delete).toHaveBeenCalledWith({ where: { id: 'dec-1' } });
      expect(tx.sharedTeacherMark.findMany).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, teacherId: { in: [A] } }, select: { teacherId: true } });
    });

    it('an undo goes through when the other school cannot be asked, and says that it was not', async () => {
      const answer = await undone(() => Promise.reject(new Error('function app.shared_teacher_day(date) does not exist')));
      expect(answer).toEqual({ lessonId: LESSON, absenceId: ABSENCE, elsewhereUnchecked: true });
      expect(tx.teacherAbsenceCover.delete).toHaveBeenCalledWith({ where: { id: 'dec-1' } });
    });

    it('a vikarie undone on a lesson that stays cancelled expects nobody there', async () => {
      world({ status: 'CANCELLED', cancelCause: 'OTHER', teachers: [{ teacherId: S, role: 'SUBSTITUTE' }] }, [decision()]);
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: A }]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.sharedTeacherMark.findMany).not.toHaveBeenCalled();
    });

    it.each([
      ['kept its lesson’s teachers', { teachersWhenLeft: { lead: A, co: B } }],
      ['kept nothing', {}],
    ])('a vikarie who has the lesson by now, on a pass that %s, stood there all along and is not asked about', async (_case, pass) => {
      world({ masterLessonId: 'm1', studentGroup: { academicYearId: 'y1' }, teachers: [{ teacherId: S, role: 'SUBSTITUTE' }], ...pass }, [decision()]);
      tx.masterLesson.findMany.mockResolvedValue([{ id: 'm1', teacherId: S, coTeacherId: null }]);
      tx.user.findMany.mockResolvedValue([{ id: A }]);
      tx.sharedTeacherMark.findMany.mockResolvedValue([{ teacherId: S }]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.calendarLessonTeacher.createMany.mock.calls.flatMap(([args]: [{ data: Array<{ teacherId: string; role: string }> }]) => args.data.map((row) => `${row.teacherId}:${row.role}`))).toContain(`${S}:LEAD`);
      expect(tx.sharedTeacherMark.findMany).not.toHaveBeenCalled();
    });

    it('a cancellation undone expects everybody on the lesson again; a lesson that stays cancelled expects nobody', async () => {
      world({ status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE', teachers: [{ teacherId: A, role: 'LEAD' }] }, [
        decision({ decision: 'CANCELLED', substituteId: null, removedTeachers: [] }),
      ]);
      jest.spyOn(calendar, 'reinstateInTransaction').mockResolvedValue(undefined as never);
      tx.sharedTeacherMark.findMany.mockResolvedValue([]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.sharedTeacherMark.findMany).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, teacherId: { in: [A] } }, select: { teacherId: true } });
      tx.sharedTeacherMark.findMany.mockClear();
      world({ status: 'CANCELLED', cancelCause: 'OTHER', teachers: [{ teacherId: A, role: 'LEAD' }] }, [
        decision({ decision: 'CANCELLED', substituteId: null, removedTeachers: [] }),
      ]);
      await cover.undo(LESSON, ABSENCE, testUser());
      expect(tx.sharedTeacherMark.findMany).not.toHaveBeenCalled();
    });
  });

  it('the board refuses a window over seven days or backwards', async () => {
    expect(await codeOf(cover.board('2026-10-14', '2026-10-21', testUser()))).toBe('COVER_RANGE');
    expect(await codeOf(cover.board('2026-10-14', '2026-10-13', testUser()))).toBe('COVER_RANGE');
  });

  it('the board maps the pairs, the summary and the absences’ periods — never a reason', async () => {
    const rows = [
      {
        absenceId: ABSENCE,
        absentTeacherId: A,
        lessonId: LESSON,
        isLive: true,
        decisionId: null,
        decision: null,
        decidedAt: null,
        removedTeachers: null,
        date: '2026-10-14',
        startsAt: START,
        endsAt: END,
        subjectId: 'subj',
        studentGroupId: 'grp',
        roomId: null,
        lessonStatus: 'SCHEDULED',
        cancelCause: null,
        absenceStartsAt: new Date('2026-10-13T22:00:00.000Z'),
        absenceEndsAt: new Date('2026-10-14T22:00:00.000Z'),
        absenceStatus: 'ACTIVE',
        teachers: [{ teacherId: A, role: 'LEAD' }],
        extraGroupIds: [],
        coveringSubstituteIds: [],
      },
    ];
    // The board's pairs, and app.substitute_noted_lessons's answer that the
    // lesson has a note (Lektionslogg).
    tx.$queryRaw.mockImplementation((statement: unknown) =>
      Promise.resolve(noteQuery(statement) ? [{ id: LESSON }] : rows),
    );
    tx.teacherAbsence.findMany.mockResolvedValue([
      { id: ABSENCE, userId: A, startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-14T22:00:00.000Z') },
    ]);
    const board = await cover.board('2026-10-14', '2026-10-14', testUser({ channel: 'WEB' }));
    expect(board.summary).toEqual({ open: 1, covered: 0, cancelled: 0, handled: 0, passedOpen: 0 });
    // Lektionslogg: that the lesson's own teacher left a note, never the note.
    expect(board.notedLessonIds).toEqual([LESSON]);
    const asked = tx.$queryRaw.mock.calls.find(([statement]) => noteQuery(statement));
    expect((asked![0] as { values: unknown[] }).values).toEqual([[LESSON]]);
    // The administrator's own read of the notes would find none (no arm).
    expect(tx.lessonSubstituteNote.findMany).not.toHaveBeenCalled();
    // Who is away, without why, recorded once with the reader's channel.
    expect(recordedReads(tx)).toEqual([{ kind: 'STAFF_ABSENCES', channel: 'WEB', ids: [A] }]);
    expect(board.absences).toEqual([
      { id: ABSENCE, userId: A, startsAt: '2026-10-13T22:00:00.000Z', endsAt: '2026-10-14T22:00:00.000Z' },
    ]);
    expect(tx.teacherAbsence.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true, userId: true, startsAt: true, endsAt: true } }),
    );
    expect(JSON.stringify(board)).not.toMatch(/"reason(Id)?":/);
  });

  it('the board shows the questions asked about its lessons and what each colleague answered, ids and answers only, and records whom it names', async () => {
    tx.$queryRaw.mockImplementation((statement: unknown) =>
      Promise.resolve(
        noteQuery(statement)
          ? []
          : [
              {
                absenceId: ABSENCE,
                absentTeacherId: A,
                lessonId: LESSON,
                isLive: true,
                decisionId: null,
                decision: null,
                decidedAt: null,
                removedTeachers: [],
                date: '2026-10-14',
                startsAt: START,
                endsAt: END,
                subjectId: 'subj',
                studentGroupId: 'grp',
                roomId: null,
                lessonStatus: 'SCHEDULED',
                cancelCause: null,
                absenceStartsAt: new Date('2026-10-13T22:00:00.000Z'),
                absenceEndsAt: new Date('2026-10-14T22:00:00.000Z'),
                absenceStatus: 'ACTIVE',
                teachers: [{ teacherId: A, role: 'LEAD' }],
                extraGroupIds: [],
                coveringSubstituteIds: [],
              },
            ],
      ),
    );
    tx.teacherAbsence.findMany.mockResolvedValue([]);
    tx.coverRequest.findMany.mockResolvedValue([
      {
        id: 'req-1',
        status: 'OPEN',
        createdAt: NOW,
        expiresAt: new Date(NOW.getTime() + 3_600_000),
        requestedByUserId: B,
        acceptedByUserId: null,
        lessons: [{ absenceId: ABSENCE, calendarLessonId: LESSON }],
        recipients: [
          { userId: S, answer: 'PENDING', answeredAt: null },
          { userId: T, answer: 'DECLINED', answeredAt: NOW },
        ],
      },
    ]);
    tx.coverConfirmation.findMany.mockResolvedValue([]);
    const board = await cover.board('2026-10-14', '2026-10-14', testUser({ channel: 'WEB' }));
    expect(board.requests).toEqual([
      {
        id: 'req-1',
        status: 'OPEN',
        createdAt: NOW.toISOString(),
        expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
        requestedByUserId: B,
        acceptedByUserId: null,
        pairs: [{ absenceId: ABSENCE, lessonId: LESSON }],
        recipients: [
          { userId: S, answer: 'PENDING', answeredAt: null },
          { userId: T, answer: 'DECLINED', answeredAt: NOW.toISOString() },
        ],
      },
    ]);
    expect(board.confirmations).toEqual([]);
    expect(tx.coverRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { lessons: { some: { calendarLessonId: { in: [LESSON] } } } } }),
    );
    expect(recordedReads(tx)).toContainEqual({ kind: 'EMPLOYMENT', channel: 'WEB', ids: [S, T] });
  });

  it('the board records the absent teacher of a pair whose absence has ended too, and an empty board records nothing', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    tx.teacherAbsence.findMany.mockResolvedValue([]);
    const empty = await cover.board('2026-10-14', '2026-10-14', testUser());
    expect(recordedReads(tx)).toEqual([]);
    expect(empty.notedLessonIds).toEqual([]);
    expect(tx.$queryRaw.mock.calls.some(([statement]) => noteQuery(statement))).toBe(false);
    tx.$queryRaw.mockResolvedValue([
      {
        absenceId: ABSENCE,
        absentTeacherId: B,
        lessonId: LESSON,
        isLive: true,
        decisionId: null,
        decision: null,
        decidedAt: null,
        removedTeachers: null,
        date: '2026-10-14',
        startsAt: START,
        endsAt: END,
        subjectId: 'subj',
        studentGroupId: 'grp',
        roomId: null,
        lessonStatus: 'SCHEDULED',
        cancelCause: null,
        absenceStartsAt: new Date('2026-10-13T22:00:00.000Z'),
        absenceEndsAt: new Date('2026-10-14T22:00:00.000Z'),
        absenceStatus: 'WITHDRAWN',
        teachers: [{ teacherId: B, role: 'LEAD' }],
        extraGroupIds: [],
        coveringSubstituteIds: [],
      },
    ]);
    tx.teacherAbsence.findMany.mockResolvedValue([
      { id: 'abs-2', userId: A, startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-14T22:00:00.000Z') },
    ]);
    await cover.board('2026-10-14', '2026-10-14', testUser());
    expect(recordedReads(tx)).toEqual([{ kind: 'STAFF_ABSENCES', channel: null, ids: [A, B] }]);
  });

  it('the board lists the absent teachers’ rastvaktspass beside the lessons, and records their teachers (Rastvakt i vardagen)', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    // B is away all Wednesday; her pass on the yard runs 10:00–10:20.
    tx.teacherAbsence.findMany.mockResolvedValue([
      { id: ABSENCE, userId: B, startsAt: new Date('2026-10-13T22:00:00.000Z'), endsAt: new Date('2026-10-14T22:00:00.000Z') },
    ]);
    tx.supervisionShift.findMany.mockResolvedValue([
      {
        id: 'shift', academicYearId: 'year', areaId: 'area', userId: B, dayOfWeek: 3,
        startTime: new Date('1970-01-01T10:00:00Z'), endTime: new Date('1970-01-01T10:20:00Z'), validFrom: null, validTo: null,
      },
    ]);
    tx.supervisionArea.findMany.mockResolvedValue([{ id: 'area', name: 'Skolgården', siteId: null, minGradeLevel: null, maxGradeLevel: null }]);
    tx.academicYear.findMany.mockResolvedValue([
      { id: 'year', startDate: new Date('2026-08-17T00:00:00Z'), endDate: new Date('2027-06-11T00:00:00Z'), gradeNumbering: 'NIOARIG' },
    ]);
    const board = await cover.board('2026-10-14', '2026-10-14', testUser());
    expect(board.supervision).toEqual([
      expect.objectContaining({
        shiftId: 'shift',
        date: '2026-10-14',
        absenceId: ABSENCE,
        absentTeacherId: B,
        areaId: 'area',
        startsAt: '2026-10-14T08:00:00.000Z',
        endsAt: '2026-10-14T08:20:00.000Z',
        status: 'OPEN',
      }),
    ]);
    expect(board.supervisionSummary).toEqual({ open: 1, covered: 0, handled: 0, passedOpen: 0 });
    expect(recordedReads(tx)).toEqual([{ kind: 'STAFF_ABSENCES', channel: null, ids: [B] }]);
    expect(JSON.stringify(board)).not.toMatch(/"(reason(Id)?|note)":/);
  });

  describe('how the notices of a batch are cut (lessonsOf, piecesOf)', () => {
    const effectsOf = (count: number): CoverEffects => ({
      ...emptyEffects(),
      lessonIds: Array.from({ length: count }, (_, index) => `L${index}`),
      classNotices: Array.from({ length: count }, (_, index) => ({ lessonId: `L${index}`, type: 'LESSON_CANCELLED' as const, teacherIds: [A] })),
      notices: [{ kind: 'COVER' as const, lessonId: 'L0', userId: S }],
      closedRequests: [{ requestId: 'R1', lessonIds: ['L0'], recipientIds: [B] }],
    });

    it('cuts at NOTICE_PIECE_LESSONS lessons, keeps each lesson\'s notices with it, and lets the questions that were closed go with the first piece only', () => {
      const pieces = piecesOf(effectsOf(60));
      expect(pieces.map((piece) => piece.lessonIds.length)).toEqual([25, 25, 10]);
      expect(pieces.map((piece) => piece.classNotices.length)).toEqual([25, 25, 10]);
      expect(pieces.map((piece) => piece.notices.length)).toEqual([1, 0, 0]);
      expect(pieces.map((piece) => piece.closedRequests.length)).toEqual([1, 0, 0]);
      expect(pieces.flatMap((piece) => piece.lessonIds)).toEqual(lessonsOf(effectsOf(60)));
    });

    it('counts a lesson once however many notices it has, and the lessons the notices name that lessonIds does not', () => {
      const one = { ...effectsOf(1), classNotices: [...effectsOf(1).classNotices, ...effectsOf(1).classNotices], notices: [{ kind: 'COVER' as const, lessonId: 'L9', userId: S }] };
      expect(lessonsOf(one)).toEqual(['L0', 'L9']);
      expect(piecesOf({ ...emptyEffects(), closedRequests: [{ requestId: 'R', lessonIds: [], recipientIds: [B] }] })).toHaveLength(1);
      expect(piecesOf(emptyEffects())).toEqual([]);
    });

    it('keeps a press whose notices are told by week (G5c) in one piece, whatever its size, or a person would be told of one week twice', () => {
      const pieces = piecesOf({ ...effectsOf(60), byWeek: true });
      expect(pieces).toHaveLength(1);
      expect(pieces[0]!.lessonIds).toHaveLength(60);
      expect(pieces[0]!.byWeek).toBe(true);
      expect(piecesOf({ ...emptyEffects(), byWeek: true })).toEqual([]);
      // A lesson two absent teachers shared is decided twice and said once: `unnotified` is counted by the web.
      const twice = { ...effectsOf(2), byWeek: true };
      expect(piecesOf({ ...twice, lessonIds: [...twice.lessonIds, ...twice.lessonIds] })[0]!.lessonIds).toEqual(twice.lessonIds);
    });

    // An Ångra's notices (D9): lessons L0…, in weeks of `perWeek` lessons, each taken from S.
    const undone = (count: number, perWeek: number, who: (index: number) => string = () => S): CoverEffects => ({
      ...emptyEffects(),
      lessonIds: Array.from({ length: count }, (_, index) => `L${index}`),
      notices: Array.from({ length: count }, (_, index) => ({ kind: 'WITHDRAWN' as const, lessonId: `L${index}`, userId: who(index) })),
      undoneWeeks: Object.fromEntries(Array.from({ length: count }, (_, index) => [`L${index}`, `W${Math.floor(index / perWeek)}`])),
    });

    it('cuts an Ångra between the people’s weeks (D9), filling each piece to NOTICE_PIECE_LESSONS, and keeps the weeks on each piece', () => {
      const pieces = piecesOf(undone(48, 8));
      expect(pieces.map((piece) => piece.lessonIds.length)).toEqual([24, 24]);
      expect(pieces.map((piece) => piece.notices.length)).toEqual([24, 24]);
      expect(pieces.every((piece) => piece.undoneWeeks !== undefined)).toBe(true);
    });

    it('keeps a week of more than NOTICE_PIECE_LESSONS lessons in one piece of its own', () => {
      expect(piecesOf(undone(70, 35)).map((piece) => piece.lessonIds.length)).toEqual([35, 35]);
    });

    it('keeps together the lessons of a week that share a person, also when they were not met together, and also through a second person', () => {
      // Every other lesson is taken from S, the rest from A; L1 also gives the pass back to S, which binds A’s week to S’s.
      const both = undone(40, 40, (index) => (index % 2 === 0 ? S : A));
      const apart = piecesOf(both);
      expect(apart.map((piece) => [...new Set(piece.notices.map((notice) => notice.userId))])).toEqual([[S], [A]]);
      const bound = piecesOf({ ...both, notices: [...both.notices, { kind: 'COVER' as const, lessonId: 'L1', userId: S }] });
      expect(bound).toHaveLength(1);
    });

    it('keeps a chain together when a lesson already in one person’s week joins another’s', () => {
      // A has L0…L13, B has L14…L27 and also L1.
      const ids = Array.from({ length: 28 }, (_, index) => `L${index}`);
      const effects: CoverEffects = {
        ...emptyEffects(),
        lessonIds: ids,
        notices: [...ids.map((lessonId, index) => ({ kind: 'WITHDRAWN' as const, lessonId, userId: index < 14 ? A : B })), { kind: 'COVER' as const, lessonId: 'L1', userId: B }],
        undoneWeeks: Object.fromEntries(ids.map((id) => [id, 'W'])),
      };
      expect(piecesOf(effects)).toHaveLength(1);
    });

    it('merges the weeks of every lesson of a press', () => {
      const all = emptyEffects();
      merge(all, { ...emptyEffects(), lessonIds: ['a'], undoneWeeks: { a: 'W' } });
      merge(all, { ...emptyEffects(), lessonIds: ['b'], undoneWeeks: { b: 'W' } });
      expect(all.undoneWeeks).toEqual({ a: 'W', b: 'W' });
    });

    it('lets the same person’s two weeks go in two pieces', () => {
      expect(piecesOf(undone(60, 20)).map((piece) => piece.lessonIds.length)).toEqual([20, 20, 20]);
    });

    it('writes the notices of as many lessons as one write decides in its own transaction, and of one more after the commit, in pieces of their own with the answer\'s report', async () => {
      world();
      const many = (count: number) => ({ ...effectsOf(count), notices: [], closedRequests: [] });
      const within = many(NOTICES_IN_THE_DECISION_MAX);
      await cover.tellWithin(tx as never, testUser(), within);
      expect(within.told).toBe(true);
      expect(notifications.notifyUsers).toHaveBeenCalled();
      notifications.notifyUsers.mockClear();
      const beyond = many(NOTICES_IN_THE_DECISION_MAX + 1);
      await cover.tellWithin(tx as never, testUser(), beyond);
      expect(beyond.told).toBeUndefined();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
      prisma.withRls.mockClear();
      await expect(cover.afterCommit(testUser(), beyond)).resolves.toEqual({ unnotified: [] });
      // One more than the most: pieces of NOTICE_PIECE_LESSONS, each in a transaction of its own.
      expect(prisma.withRls).toHaveBeenCalledTimes(Math.ceil((NOTICES_IN_THE_DECISION_MAX + 1) / NOTICE_PIECE_LESSONS));
    });
  });

  describe('the notices of a decision never vanish silently (g1 of the time-limit review)', () => {
    const decide = () => cover.decide(LESSON, { absenceId: ABSENCE, kind: 'SUBSTITUTE', substituteId: S, expected: 'OPEN' }, testUser());

    beforeEach(() => {
      jest.spyOn(cover as unknown as { pause: (ms: number) => Promise<void> }, 'pause').mockResolvedValue(undefined);
    });

    it('a notice that cannot be written does not take the decision with it: it is rolled back to its savepoint, the mail it queued is taken off, and the notice is tried after the commit, in a piece of its own', async () => {
      world();
      notifications.notifyUsers.mockRejectedValueOnce(new Error('down'));
      await expect(decide()).resolves.toMatchObject({ lessonId: LESSON });
      const statements = (tx.$executeRawUnsafe as unknown as jest.Mock).mock.calls.map(([sql]: [unknown]) => String(sql));
      expect(statements.some((sql) => sql.startsWith('SAVEPOINT cover_notices_'))).toBe(true);
      expect(statements.some((sql) => sql.startsWith('ROLLBACK TO SAVEPOINT cover_notices_'))).toBe(true);
      expect(notifications.outboxTruncate).toHaveBeenCalledTimes(1);
      // The second try is the piece after the commit, and it is written: nothing is said as lost.
      expect(notifications.notifyUsers.mock.calls.length).toBeGreaterThan(1);
      await expect(decide()).resolves.not.toHaveProperty('unnotified');
    });

    it('says in the answer which lessons it could not tell when every try of a piece fails (three tries, and nothing of the lesson in the log)', async () => {
      world();
      notifications.notifyUsers.mockRejectedValue(new Error('down'));
      const logged: string[] = [];
      jest.spyOn((cover as unknown as { logger: { error: (message: string) => void } }).logger, 'error').mockImplementation((message: string) => void logged.push(message));
      const answer = await decide();
      expect(answer).toMatchObject({ lessonId: LESSON, unnotified: [LESSON] });
      // The savepoint's try inside the decision, then the three tries of the piece after it.
      expect(notifications.notifyUsers.mock.calls.length).toBeGreaterThanOrEqual(4);
      expect(logged).toEqual(['Cover notices were not written [lessons=1, last=Error]']);
      expect(realtime.notifyCoverBoardChanged).toHaveBeenCalled();
      // The piece never got as far as its broadcast, and the teacher apps hear of a lesson from nothing else: the lesson is sent after the pieces, in a transaction of its own.
      expect(realtime.notifyLessonsChanged).toHaveBeenCalledTimes(1);
      expect(realtime.notifyLessonsChanged).toHaveBeenCalledWith(tx, [LESSON]);
    });

    describe('the teacher apps are told of the lessons of a piece that was not written (g579, follow-up)', () => {
      const lessons = (count: number): CoverEffects => ({
        ...emptyEffects(),
        lessonIds: Array.from({ length: count }, (_, index) => `L${index}`),
        classNotices: Array.from({ length: count }, (_, index) => ({ lessonId: `L${index}`, type: 'LESSON_CANCELLED' as const, teacherIds: [A] })),
      });
      const pieceWrites = (...outcomes: boolean[]) => {
        const tell = jest.spyOn(cover as unknown as { tellPiece: () => Promise<boolean> }, 'tellPiece');
        for (const outcome of outcomes) tell.mockResolvedValueOnce(outcome);
        return tell;
      };

      it('sends exactly the lessons of the piece that failed, once, and none of the lessons of the pieces that were written (they broadcast in their own transactions)', async () => {
        world();
        pieceWrites(true, false, true);
        const answer = await cover.afterCommit(testUser(), lessons(60));
        expect(answer.unnotified).toEqual(piecesOf(lessons(60))[1]!.lessonIds);
        expect(realtime.notifyLessonsChanged).toHaveBeenCalledTimes(1);
        expect(realtime.notifyLessonsChanged).toHaveBeenCalledWith(tx, answer.unnotified);
      });

      it('sends every lesson of the pieces the time had run out for (they were not tried), and says them as not written', async () => {
        world();
        const base = Date.now();
        jest.spyOn(Date, 'now').mockReturnValueOnce(base).mockReturnValue(base + NOTICES_BUDGET_MS + 1);
        jest.spyOn((cover as unknown as { logger: { error: (message: string) => void } }).logger, 'error').mockImplementation(() => undefined);
        const tell = pieceWrites();
        const answer = await cover.afterCommit(testUser(), lessons(60));
        expect(tell).not.toHaveBeenCalled();
        expect(answer.unnotified).toHaveLength(60);
        expect(realtime.notifyLessonsChanged).toHaveBeenCalledWith(tx, lessonsOf(lessons(60)));
      });

      it('sends nothing more when every piece was written: the pieces told the apps themselves', async () => {
        world();
        pieceWrites(true, true, true);
        await expect(cover.afterCommit(testUser(), lessons(60))).resolves.toEqual({ unnotified: [] });
        expect(realtime.notifyLessonsChanged).not.toHaveBeenCalled();
      });

      it('sends only the lessons of the pieces the time ran out for when the first piece was written before it did: that piece broadcast its own, and is not sent twice', async () => {
        world();
        const base = Date.now();
        // The deadline is taken from the first reading, the first piece is begun before it and the second after it.
        jest.spyOn(Date, 'now').mockReturnValueOnce(base).mockReturnValueOnce(base).mockReturnValue(base + NOTICES_BUDGET_MS + 1);
        jest.spyOn((cover as unknown as { logger: { error: (message: string) => void } }).logger, 'error').mockImplementation(() => undefined);
        const tell = pieceWrites(true);
        const answer = await cover.afterCommit(testUser(), lessons(60));
        const later = piecesOf(lessons(60)).slice(1).flatMap((piece) => piece.lessonIds);
        expect(tell).toHaveBeenCalledTimes(1);
        expect(answer.unnotified).toEqual(later);
        expect(realtime.notifyLessonsChanged).toHaveBeenCalledTimes(1);
        expect(realtime.notifyLessonsChanged).toHaveBeenCalledWith(tx, later);
      });

      it('begins a piece one millisecond before the budget is spent, and none at it', async () => {
        world();
        const base = Date.now();
        jest.spyOn(Date, 'now').mockReturnValueOnce(base).mockReturnValueOnce(base + NOTICES_BUDGET_MS - 1).mockReturnValue(base + NOTICES_BUDGET_MS);
        jest.spyOn((cover as unknown as { logger: { error: (message: string) => void } }).logger, 'error').mockImplementation(() => undefined);
        const tell = pieceWrites(true);
        const answer = await cover.afterCommit(testUser(), lessons(60));
        expect(tell).toHaveBeenCalledTimes(1);
        expect(answer.unnotified).toEqual(piecesOf(lessons(60)).slice(1).flatMap((piece) => piece.lessonIds));
      });

      it('a piece that carried a rastvaktspass and was not written sends its lessons, and never the pass: the pass is said by its shift in the answer, and a shift is not a lesson', async () => {
        world();
        const pass = { kind: 'COVER' as const, userId: S, shiftId: 'shift-1', date: '2026-10-14', areaId: 'area-1', startsAt: START, endsAt: END };
        const effects = { ...lessons(30), passNotices: [pass] };
        pieceWrites(false, true);
        const answer = await cover.afterCommit(testUser(), effects);
        const first = piecesOf(effects)[0]!.lessonIds;
        expect(first).toHaveLength(25);
        expect(answer.unnotified).toEqual([...first, 'shift-1']);
        expect(realtime.notifyLessonsChanged).toHaveBeenCalledTimes(1);
        expect(realtime.notifyLessonsChanged).toHaveBeenCalledWith(tx, first);
      });

      it('a send that fails is a line in the log and never an error: the answer still says what could not be written', async () => {
        world();
        pieceWrites(false);
        const warned: string[] = [];
        jest.spyOn((cover as unknown as { logger: { warn: (message: string) => void } }).logger, 'warn').mockImplementation((message: string) => void warned.push(message));
        prisma.withRls.mockRejectedValueOnce(new Error('no connection'));
        const answer = await cover.afterCommit(testUser(), lessons(10));
        expect(answer.unnotified).toHaveLength(10);
        // What failed is named by its class and never by its message (it may carry a person's data): a refused connection, a transaction that ran out and a bug are told apart in the log.
        expect(warned).toEqual(['Cover lessons not broadcast after commit [lessons=10, Error]']);
        expect(warned.join(' ')).not.toContain('no connection');
      });
    });

    it('a piece is told under one key, whatever the number of tries, so that a try that did commit and was not heard of tells nobody twice', async () => {
      world();
      notifications.notifyUsers.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'));
      await decide();
      const keys = new Set(notifications.notifyUsers.mock.calls.slice(1).map(([, options]) => String(options.idempotencyKey).split(':')[0]));
      expect(keys.size).toBe(1);
    });
  });

  it('a decision on a lesson nobody can reach is 404 before anything is written', async () => {
    world();
    tx.calendarLesson.findUnique.mockResolvedValue(null);
    await expect(cover.undo(LESSON, ABSENCE, testUser())).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.teacherAbsenceCover.delete).not.toHaveBeenCalled();
  });
});
