import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  createPrismaMock,
  createTxMock,
  testUser,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { CalendarLessonsService } from './calendar-lessons.service';

const LESSON_ID = '44444444-4444-4444-8444-444444444444';
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const GROUP_ID = '55555555-5555-4555-8555-555555555555';
const ROOM_ID = '66666666-6666-4666-8666-666666666666';
const NEW_ROOM_ID = '77777777-7777-4777-8777-777777777777';
const SUBJECT_ID = '88888888-8888-4888-8888-888888888888';
const TEACHER_ID = '99999999-9999-4999-8999-999999999999';
const SUB_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STUDENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GUARDIAN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const STARTS_AT = new Date('2026-08-10T08:00:00.000Z');
const ENDS_AT = new Date('2026-08-10T09:00:00.000Z');

/*
 * The database as Prisma answers it.
 *
 * A stub that resolves a whole row hands the service every column whether its
 * query asked for it or not, so a `select` that forgot a column the service
 * goes on to read passes here and fails in production as `undefined`. These
 * answer the way Prisma 5 does: only the selected columns come back, a select
 * with nothing truthy in it is refused before anything is read, a relation
 * named as `{}` comes back whole, and a findUnique or update without its key
 * is refused.
 */
type Row = Record<string, any>;
type Query = { where?: Row; select?: Row; data?: Row };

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

/** findMany over a table: every row, as the query selects it. */
const answerRows =
  (rows: Row[]) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    return Promise.resolve(rows.map((row) => project(row, query.select)));
  };

/** findUnique by id over a table. */
const answerById =
  (rows: Row[]) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    if (query.where?.id === undefined) {
      throw new Error('Prisma refuses a findUnique without its unique key.');
    }
    const row = rows.find((candidate) => candidate.id === query.where?.id);
    return Promise.resolve(row ? project(row, query.select) : null);
  };

/** findFirst: the query is validated whether or not anything is found. */
const answerFirst =
  (hit: Row | null) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    return Promise.resolve(hit ? project(hit, query.select) : null);
  };

/** update by id: the stored row with the write applied, as selected. */
const answerUpdate =
  (stored: Row) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    if (query.where?.id === undefined) {
      throw new Error('Prisma refuses an update without its unique key.');
    }
    return Promise.resolve(project({ ...stored, ...query.data }, query.select));
  };

describe('CalendarLessonsService', () => {
  let service: CalendarLessonsService;
  let tx: TxMock;
  let prisma: PrismaMock;
  let realtime: { notifyLessonChanged: jest.Mock };
  let notifications: { notifyUsers: jest.Mock; recipientsForLessons: jest.Mock; childrenToName: jest.Mock };

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    realtime = { notifyLessonChanged: jest.fn().mockResolvedValue(undefined) };
    notifications = {
      notifyUsers: jest.fn().mockResolvedValue(2),
      recipientsForLessons: jest.fn().mockResolvedValue([STUDENT_ID, GUARDIAN_ID]),
      childrenToName: jest.fn().mockResolvedValue(new Map()),
    };
    service = new CalendarLessonsService(
      prisma as unknown as PrismaService,
      realtime as unknown as RealtimeService,
      notifications as unknown as NotificationsService,
    );
  });

  /** The shape `requireLesson` selects. */
  const baseLesson = (overrides: Record<string, unknown> = {}) => ({
    id: LESSON_ID,
    schoolId: SCHOOL_ID,
    status: 'SCHEDULED',
    note: null,
    date: new Date('2026-08-10T00:00:00.000Z'),
    startsAt: STARTS_AT,
    endsAt: ENDS_AT,
    roomId: ROOM_ID,
    subjectId: SUBJECT_ID,
    studentGroupId: GROUP_ID,
    subject: { name: 'Mathematics' },
    teachers: [{ teacherId: TEACHER_ID }],
    ...overrides,
  });

  /** The lesson as the database holds it; `requireLesson` reads it by id. */
  const storeLesson = (overrides: Record<string, unknown> = {}) =>
    tx.calendarLesson.findUnique.mockImplementation(answerById([baseLesson(overrides)]));

  describe('cancel', () => {
    const arrangeCancel = (overrides: Record<string, unknown> = {}) => {
      storeLesson(overrides);
      tx.calendarLesson.update.mockImplementation(answerUpdate(baseLesson(overrides)));
    };

    it('cancels a scheduled lesson, storing the reason as the note', async () => {
      arrangeCancel();
      const user = testUser();

      await expect(
        service.cancel(LESSON_ID, { reason: 'Fire drill' }, user),
      ).resolves.toEqual({ id: LESSON_ID, status: 'CANCELLED', note: 'Fire drill' });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(prisma.withSystemTransaction).not.toHaveBeenCalled();
      expect(tx.calendarLesson.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: LESSON_ID },
          data: { status: 'CANCELLED', note: 'Fire drill', cancelCause: 'MANUAL' },
        }),
      );
    });

    it('cancelIn does it all in the transaction it is given, opens none, and leaves only the board’s broadcast for after the commit (the klasslärare’s publication runs it inside its own)', async () => {
      arrangeCancel();
      const notifyBoard = jest.fn();
      (service as unknown as { realtime: { notifyCoverBoardChanged: jest.Mock } }).realtime.notifyCoverBoardChanged = notifyBoard;
      const done = await service.cancelIn(tx as never, LESSON_ID, { reason: 'Fire drill' }, testUser());
      expect(done.updated).toEqual({ id: LESSON_ID, status: 'CANCELLED', note: 'Fire drill' });
      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(tx.calendarLesson.update).toHaveBeenCalledTimes(1);
      expect(realtime.notifyLessonChanged).toHaveBeenCalledWith(tx, LESSON_ID);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ type: 'LESSON_CANCELLED' }));
      // Said when the caller says it, once the transaction has committed, and not before.
      expect(notifyBoard).not.toHaveBeenCalled();
      done.announce();
      expect(notifyBoard).toHaveBeenCalledWith(SCHOOL_ID, '2026-08-10', '2026-08-10');
    });

    it('cancelIn leaves the broadcast of the lesson to its caller when it is asked to, and makes it in the transaction otherwise (as cancel always did)', async () => {
      arrangeCancel();
      await service.cancelIn(tx as never, LESSON_ID, { reason: 'Fire drill' }, testUser(), { broadcastLesson: false });
      expect(realtime.notifyLessonChanged).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ type: 'LESSON_CANCELLED' }));
      arrangeCancel();
      await service.cancelIn(tx as never, LESSON_ID, { reason: 'Fire drill' }, testUser());
      expect(realtime.notifyLessonChanged).toHaveBeenCalledWith(tx, LESSON_ID);
    });

    it('records the cause the caller names, and MANUAL when it names none', async () => {
      // The teacher-absence page says why; the free-text reason stays the
      // note pupils read, and is never a category.
      arrangeCancel();
      await expect(
        service.cancel(LESSON_ID, { reason: 'Sjuk', cause: 'TEACHER_UNAVAILABLE' }, testUser()),
      ).resolves.toEqual({ id: LESSON_ID, status: 'CANCELLED', note: 'Sjuk' });
      expect(tx.calendarLesson.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: 'CANCELLED', note: 'Sjuk', cancelCause: 'TEACHER_UNAVAILABLE' },
        }),
      );
    });

    it('TEACHER_UNAVAILABLE for a teacher with an absence records the board’s CANCELLED decision, so ending the absence early cannot leave it behind', async () => {
      arrangeCancel({ teachers: [{ teacherId: TEACHER_ID, role: 'LEAD' }] });
      tx.teacherAbsence.findMany.mockResolvedValue([{ id: 'abs-1', userId: TEACHER_ID }]);

      await service.cancel(LESSON_ID, { reason: 'Sjuk', cause: 'TEACHER_UNAVAILABLE' }, testUser());

      // The absent teacher's lock and rows are taken before the lesson is written (lockAbsent, U14).
      expect(tx.$executeRaw.mock.invocationCallOrder[tx.$executeRaw.mock.calls.findIndex(([sql]) => (sql as { sql: string }).sql.includes('"TeacherAbsences"'))]!)
        .toBeLessThan(tx.calendarLesson.update.mock.invocationCallOrder[0]!);
      expect(tx.teacherAbsence.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: 'ACTIVE', userId: { in: [TEACHER_ID] }, startsAt: { lt: ENDS_AT }, endsAt: { gt: STARTS_AT } }),
          select: { id: true, userId: true },
        }),
      );
      expect(tx.teacherAbsenceCover.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          absenceId: 'abs-1',
          calendarLessonId: LESSON_ID,
          absentTeacherId: TEACHER_ID,
          decision: 'CANCELLED',
          removedTeachers: [],
          substituteId: null,
        }),
      });
    });

    it('records no decision for another cause, or when nobody on the lesson is away', async () => {
      arrangeCancel({ teachers: [{ teacherId: TEACHER_ID, role: 'LEAD' }] });
      tx.teacherAbsence.findMany.mockResolvedValue([{ id: 'abs-1', userId: TEACHER_ID }]);
      await service.cancel(LESSON_ID, { reason: 'Brandövning', cause: 'MANUAL' }, testUser());
      expect(tx.teacherAbsenceCover.create).not.toHaveBeenCalled();
      // Another cause writes no decision, and holds nobody's rows.
      expect(tx.$executeRaw.mock.calls.filter(([sql]) => (sql as { sql: string }).sql.includes('"TeacherAbsences"'))).toEqual([]);

      tx.teacherAbsence.findMany.mockResolvedValue([]);
      await service.cancel(LESSON_ID, { cause: 'TEACHER_UNAVAILABLE' }, testUser());
      expect(tx.teacherAbsenceCover.create).not.toHaveBeenCalled();
    });

    it('keeps the existing note when no reason is given', async () => {
      arrangeCancel({ note: 'Bring calculators' });

      await service.cancel(LESSON_ID, {}, testUser());

      expect(tx.calendarLesson.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: 'CANCELLED', note: 'Bring calculators', cancelCause: 'MANUAL' },
        }),
      );
      // And the email says no more than it was told: no reason, no "Anledning:".
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          email: {
            subject: 'Inställd lektion: Mathematics mån 10 aug 10:00',
            body: 'Mathematics mån 10 aug 10:00 är inställd.\n\nSe schemat i Rastra Schema.',
          },
        }),
      );
    });

    it('broadcasts the change and notifies the class plus the assigned teachers', async () => {
      arrangeCancel();

      await service.cancel(LESSON_ID, { reason: 'Fire drill' }, testUser());

      expect(realtime.notifyLessonChanged).toHaveBeenCalledWith(tx, LESSON_ID);
      // The one roster reader's scope: the class, no joined group, nobody named.
      expect(notifications.recipientsForLessons).toHaveBeenCalledWith(tx, [
        { subjectId: SUBJECT_ID, groupIds: [GROUP_ID], participantIds: [] },
      ]);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          schoolId: SCHOOL_ID,
          userIds: [STUDENT_ID, GUARDIAN_ID, TEACHER_ID],
          type: 'LESSON_CANCELLED',
          meta: {
            subjectName: 'Mathematics',
            startsAt: '2026-08-10T08:00:00.000Z',
          },
          // Swedish, on the school's clock (10:00 in Stockholm, not 08:00 UTC).
          email: {
            subject: 'Inställd lektion: Mathematics mån 10 aug 10:00',
            body: 'Mathematics mån 10 aug 10:00 är inställd. Anledning: Fire drill\n\nSe schemat i Rastra Schema.',
          },
        }),
      );
    });

    it('does not tell the teacher who cancels their own lesson', async () => {
      arrangeCancel();

      await service.cancel(LESSON_ID, { reason: 'Fire drill' }, testUser({ userId: TEACHER_ID }));

      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, expect.objectContaining({ userIds: [STUDENT_ID, GUARDIAN_ID], type: 'LESSON_CANCELLED' }));
    });

    it('deduplicates a teacher who is also a group recipient', async () => {
      arrangeCancel();
      notifications.recipientsForLessons.mockResolvedValue([STUDENT_ID, TEACHER_ID]);

      await service.cancel(LESSON_ID, {}, testUser());

      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ userIds: [STUDENT_ID, TEACHER_ID] }),
      );
    });

    it.each(['CANCELLED', 'COMPLETED', 'RESCHEDULED'])(
      'refuses to cancel a %s lesson',
      async (status) => {
        arrangeCancel({ status });

        await expect(service.cancel(LESSON_ID, {}, testUser())).rejects.toThrow(
          'Only scheduled lessons can be cancelled.',
        );
        expect(tx.calendarLesson.update).not.toHaveBeenCalled();
        expect(notifications.notifyUsers).not.toHaveBeenCalled();
      },
    );

    it('404s on an unknown lesson', async () => {
      tx.calendarLesson.findUnique.mockResolvedValue(null);

      await expect(service.cancel(LESSON_ID, {}, testUser())).rejects.toThrow(
        new NotFoundException('Lesson not found.'),
      );
    });
  });

  describe('reinstate', () => {
    it('re-schedules a cancelled lesson, broadcasts, and tells the class and its teachers it goes ahead', async () => {
      storeLesson({ status: 'CANCELLED' });
      tx.calendarLesson.update.mockImplementation(
        answerUpdate(baseLesson({ status: 'CANCELLED' })),
      );
      const user = testUser();

      await expect(service.reinstate(LESSON_ID, user)).resolves.toEqual({
        id: LESSON_ID,
        status: 'SCHEDULED',
        note: null,
      });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.calendarLesson.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: LESSON_ID },
          // Held after all: the cause of a cancellation that no longer is goes.
          data: { status: 'SCHEDULED', cancelCause: null },
        }),
      );
      expect(realtime.notifyLessonChanged).toHaveBeenCalledWith(tx, LESSON_ID);
      // Told it was cancelled, so told it is not (it used to say nothing).
      expect(notifications.recipientsForLessons).toHaveBeenCalledWith(tx, [
        { subjectId: SUBJECT_ID, groupIds: [GROUP_ID], participantIds: [] },
      ]);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, {
        schoolId: SCHOOL_ID,
        userIds: [STUDENT_ID, GUARDIAN_ID, TEACHER_ID],
        children: new Map(),
        type: 'LESSON_REINSTATED',
        meta: { subjectName: 'Mathematics', startsAt: '2026-08-10T08:00:00.000Z' },
        email: {
          subject: 'Lektionen blir av: Mathematics mån 10 aug 10:00',
          body: 'Mathematics mån 10 aug 10:00 blir av som planerat.\n\nSe schemat i Rastra Schema.',
        },
      });
    });

    it.each(['SCHEDULED', 'COMPLETED', 'RESCHEDULED'])(
      'refuses to reinstate a %s lesson',
      async (status) => {
        storeLesson({ status });

        await expect(service.reinstate(LESSON_ID, testUser())).rejects.toThrow(
          'Only cancelled lessons can be reinstated.',
        );
        expect(tx.calendarLesson.update).not.toHaveBeenCalled();
      },
    );

    it('404s on an unknown lesson', async () => {
      tx.calendarLesson.findUnique.mockResolvedValue(null);

      await expect(service.reinstate(LESSON_ID, testUser())).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // A move, a room change and a reinstatement on one day take turns (day-lock.ts): each takes the lesson's row, then the day, and writes under both.
  describe('the day’s lock', () => {
    type Sql = { sql?: string; values?: unknown[] } & string[];
    const textOf = (statement: Sql): string => statement.sql ?? statement.join('?');
    const sent = () => tx.$executeRaw.mock.calls.map(([statement]: [Sql], n: number) => ({ text: textOf(statement), values: statement.values, order: tx.$executeRaw.mock.invocationCallOrder[n]! }));
    const row = () => sent().find((statement) => statement.text.includes('FOR UPDATE'));
    const dayLock = () => sent().find((statement) => statement.text.includes("'day-move:'"));
    const publication = () => tx.$queryRaw.mock.calls.findIndex(([statement]: [Sql]) => textOf(statement).includes('enter_grundschema_write'));
    const first = (mock: jest.Mock): number => mock.mock.invocationCallOrder[0]!;
    const arrangeRoom = (overrides: Record<string, unknown> = {}) => {
      storeLesson(overrides);
      tx.room.findUnique.mockImplementation(answerById([{ id: NEW_ROOM_ID }]));
      tx.calendarLesson.findFirst.mockImplementation(answerFirst(null));
      tx.roomBooking.findFirst.mockImplementation(answerFirst(null));
      tx.calendarLesson.update.mockImplementation(answerUpdate(baseLesson(overrides)));
    };

    it('a room change takes the publication lock, the row and the day before it asks whether the room is free', async () => {
      arrangeRoom();
      await service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser());
      expect(publication()).toBeGreaterThanOrEqual(0);
      expect(tx.$queryRaw.mock.invocationCallOrder[publication()]!).toBeLessThan(row()!.order);
      expect(row()!.order).toBeLessThan(first(tx.calendarLesson.findUnique));
      expect(first(tx.calendarLesson.findUnique)).toBeLessThan(dayLock()!.order);
      expect(dayLock()!.order).toBeLessThan(first(tx.calendarLesson.findFirst));
      expect(dayLock()!.values).toEqual([SCHOOL_ID, '2026-08-10']);
    });

    it('a room taken away, a room that is already the lesson’s and a completed lesson take no day', async () => {
      arrangeRoom();
      await service.changeRoom(LESSON_ID, { roomId: null }, testUser());
      await service.changeRoom(LESSON_ID, { roomId: ROOM_ID }, testUser());
      arrangeRoom({ status: 'COMPLETED' });
      await expect(service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser())).rejects.toThrow('Completed lessons cannot be changed.');
      expect(row()).toBeDefined();
      expect(dayLock()).toBeUndefined();
    });

    it('a reinstatement takes the row before it reads the lesson’s status, and the day before it writes', async () => {
      storeLesson({ status: 'CANCELLED' });
      tx.calendarLesson.update.mockImplementation(answerUpdate(baseLesson({ status: 'CANCELLED' })));
      await service.reinstate(LESSON_ID, testUser());
      expect(row()!.order).toBeLessThan(first(tx.calendarLesson.findUnique));
      expect(first(tx.calendarLesson.findUnique)).toBeLessThan(dayLock()!.order);
      expect(dayLock()!.order).toBeLessThan(first(tx.calendarLesson.update));
      expect(dayLock()!.values).toEqual([SCHOOL_ID, '2026-08-10']);
    });

    it('a reinstatement takes its teachers’ cover locks before the row, as the writers of a vikarie do', async () => {
      storeLesson({ status: 'CANCELLED' });
      tx.calendarLessonTeacher.findMany.mockResolvedValueOnce([{ teacherId: TEACHER_ID }]);
      tx.calendarLesson.update.mockImplementation(answerUpdate(baseLesson({ status: 'CANCELLED' })));
      await service.reinstate(LESSON_ID, testUser());
      const teachers = sent().find((statement) => statement.text.includes("'cover-teacher:'"))!;
      expect(teachers.values).toEqual([[TEACHER_ID]]);
      expect(teachers.order).toBeLessThan(row()!.order);
      expect(tx.calendarLessonTeacher.findMany.mock.calls[0]![0]).toEqual({ where: { calendarLessonId: LESSON_ID }, select: { teacherId: true } });
    });
  });

  describe('assignSubstitute', () => {
    const arrangeAssign = (overrides: Record<string, unknown> = {}) => {
      storeLesson(overrides);
      tx.user.findUnique.mockImplementation(
        answerById([{ id: SUB_ID, role: 'TEACHER', isActive: true }]),
      );
      tx.calendarLesson.findFirst.mockImplementation(answerFirst(null)); // no clash
      tx.calendarLesson.update.mockImplementation(answerUpdate(baseLesson(overrides)));
    };

    it('replaces all assignments with a single SUBSTITUTE row in the lesson tenant', async () => {
      arrangeAssign();
      const user = testUser();

      await expect(
        service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, user),
      ).resolves.toEqual({ id: LESSON_ID, status: 'SCHEDULED', note: null, warnings: [] });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({
        where: { calendarLessonId: LESSON_ID },
      });
      expect(tx.calendarLessonTeacher.create).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          calendarLessonId: LESSON_ID,
          teacherId: SUB_ID,
          role: 'SUBSTITUTE',
        },
      });
    });

    /*
     * A vikarie is asked the staffing policy's behörighet question for this
     * class and subject on the lesson's own date — and is never refused: under
     * REFUSE the finding comes back as a warning and the cover is assigned.
     */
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
        tx.subject.findUnique.mockResolvedValue({ name: 'Engelska' });
        // The lesson's year, asked with its class as a relation filter.
        tx.academicYear.findFirst.mockResolvedValue({ id: 'year-1', isActive: true, predecessorId: null });
        tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: 5 }]);
      };
      const held = (overrides: Record<string, unknown> = {}) => ({
        userId: SUB_ID,
        subjectId: SUBJECT_ID,
        minGradeLevel: 4,
        maxGradeLevel: 6,
        kind: 'BEHORIG',
        validFrom: null,
        validTo: null,
        ...overrides,
      });

      it('REFUSE warns and still assigns: an obehörig vikarie is the rektor’s call, not a refusal at 07:45', async () => {
        arrangeAssign();
        arrangePolicy('REFUSE', [held({ userId: 'someone-else' })]);

        await expect(
          service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()),
        ).resolves.toMatchObject({
          warnings: [
            { code: 'STAFF_TEACHER_NOT_QUALIFIED', params: { role: 'SUBSTITUTE', subject: 'Engelska', grades: '5' } },
          ],
        });
        expect(tx.calendarLessonTeacher.create).toHaveBeenCalledTimes(1);
      });

      it('asks about the lesson’s whole attendance: an extra åk 7 group widens the class’s 5 to 5–7', async () => {
        // A combined lesson. The master-lesson PATCH already derived the span
        // from every group and named pupil; the vikarie path read the main
        // group alone, so a 4–6 behörighet passed for åk 7 pupils unsaid.
        const EXTRA_GROUP = '15151515-1515-4515-8515-151515151515';
        arrangeAssign({ extraGroups: [{ studentGroupId: EXTRA_GROUP }], participants: [] });
        arrangePolicy('WARN', [held()]);
        tx.studentGroup.findMany.mockResolvedValue([
          { id: GROUP_ID, gradeLevel: 5 },
          { id: EXTRA_GROUP, gradeLevel: 7 },
        ]);

        const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

        expect(result.warnings).toEqual([
          { code: 'STAFF_TEACHER_NOT_QUALIFIED', params: { role: 'SUBSTITUTE', subject: 'Engelska', grades: '5–7' } },
        ]);
      });

      it('reads validity on the lesson’s date, not over the year', async () => {
        arrangeAssign();
        // Valid from the day after the lesson (2026-08-10).
        arrangePolicy('WARN', [held({ validFrom: new Date('2026-08-11T00:00:00.000Z') })]);

        const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

        expect(result.warnings).toHaveLength(1);
      });

      it('a vikarie behörig for the class on the day has nothing said about them', async () => {
        arrangeAssign();
        arrangePolicy('REFUSE', [held()]);

        await expect(
          service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });
      });

      it('OFF asks nothing', async () => {
        arrangeAssign();
        arrangePolicy('OFF', [held({ userId: 'someone-else' })]);

        await expect(
          service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()),
        ).resolves.toMatchObject({ warnings: [] });
        expect(tx.teacherSubjectQualification.findMany).not.toHaveBeenCalled();
      });

      /*
       * A tioårig läsår (SFS 2025:729): the class's årskurs is one higher
       * than the same åldersband in a nioårig one, and the behörighet is
       * stated in NIOARIG. The year read with the class carries its
       * numbering, handed to the check with the lesson's day as the window,
       * so a 10A is the 9 a "7–9" holds; the warning names the årskurs as the
       * year numbers it.
       */
      describe('in a tioårig läsår', () => {
        const yearNumbered = (gradeNumbering: 'NIOARIG' | 'TIOARIG', grade: number) => {
          // Projected by its select: a select without the numbering reads nioårig.
          tx.academicYear.findFirst.mockImplementation(
            answerFirst({ id: 'year-1', isActive: true, predecessorId: null, gradeNumbering }),
          );
          tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: grade }]);
        };
        const sevenToNine = () => held({ minGradeLevel: 7, maxGradeLevel: 9 });

        it('says nothing of a vikarie with a 7–9 behörighet on a 10A, reading no year beyond the class’s', async () => {
          arrangeAssign();
          arrangePolicy('WARN', [sevenToNine()]);
          yearNumbered('TIOARIG', 10);

          await expect(
            service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()),
          ).resolves.toMatchObject({ warnings: [] });
          // The numbering came with the class's year; nothing reads the year again for it.
          expect(tx.academicYear.findUnique).not.toHaveBeenCalled();
        });

        it('warns of a 7–9 vikarie on an 11, naming åk 11', async () => {
          arrangeAssign();
          arrangePolicy('REFUSE', [sevenToNine()]);
          yearNumbered('TIOARIG', 11);

          const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

          expect(result.warnings).toEqual([
            { code: 'STAFF_TEACHER_NOT_QUALIFIED', params: { role: 'SUBSTITUTE', subject: 'Engelska', grades: '11' } },
          ]);
          expect(tx.calendarLessonTeacher.create).toHaveBeenCalledTimes(1);
        });

        it('a nioårig läsår as it always was: a 7–9 vikarie on a 10 is warned of', async () => {
          arrangeAssign();
          arrangePolicy('WARN', [sevenToNine()]);
          yearNumbered('NIOARIG', 10);

          const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

          expect(result.warnings).toEqual([
            { code: 'STAFF_TEACHER_NOT_QUALIFIED', params: { role: 'SUBSTITUTE', subject: 'Engelska', grades: '10' } },
          ]);
        });
      });
    });

    it('warns of a shared teacher who is at another school then, by the school’s name alone, and assigns all the same', async () => {
      arrangeAssign();
      const usual = tx.$queryRaw.getMockImplementation();
      tx.$queryRaw.mockImplementation(async (statement: unknown) =>
        ((statement as { strings?: string[] }).strings ?? []).join('?').includes('app.shared_teacher_day(')
          ? [{ date: '2026-08-10', teacher_id: SUB_ID, school: 'Norraskolan', start_time: new Date('1970-01-01T00:00:00Z'), end_time: new Date('1970-01-01T23:00:00Z'), travel_minutes: null }]
          : usual?.(statement),
      );

      const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      expect(result.warnings).toContainEqual({ code: 'COVER_TEACHER_AT_OTHER_SCHOOL', params: { schools: 'Norraskolan' } });
      expect(tx.calendarLessonTeacher.create).toHaveBeenCalledTimes(1);
    });

    it('warns of the walk between sites a pick leaves too little time for, and assigns all the same', async () => {
      const NORRA = '10000000-0000-4000-8000-0000000000d1';
      const SODRA = '20000000-0000-4000-8000-0000000000d2';
      const NORRA_ROOM = '00000000-dddd-4ddd-8ddd-0000000000d3';
      arrangeAssign();
      // The vikarie's own lesson that day, on Norra, ends five minutes before the cover starts on Södra.
      tx.calendarLessonTeacher.findMany.mockImplementation((query: { where: { teacherId?: unknown } }) =>
        Promise.resolve(
          query.where.teacherId
            ? [
                {
                  teacherId: SUB_ID,
                  calendarLesson: {
                    id: 'their-own',
                    date: new Date('2026-08-10T00:00:00.000Z'),
                    startsAt: new Date(STARTS_AT.getTime() - 65 * 60_000),
                    endsAt: new Date(STARTS_AT.getTime() - 5 * 60_000),
                    status: 'SCHEDULED',
                    studentGroupId: 'other-group',
                    subjectId: 'other-subject',
                    roomId: NORRA_ROOM,
                  },
                },
              ]
            : [],
        ),
      );
      tx.siteTravelTime.findMany.mockResolvedValue([{ siteAId: NORRA, siteBId: SODRA, minutes: 15 }]);
      tx.site.findMany.mockResolvedValue([{ id: NORRA, name: 'Norra' }, { id: SODRA, name: 'Södra' }]);
      tx.room.findMany.mockResolvedValue([{ id: NORRA_ROOM, siteId: NORRA }, { id: ROOM_ID, siteId: SODRA }]);

      const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      expect(result.warnings).toContainEqual({
        code: 'COVER_TRAVEL_TIME_SHORT',
        params: { from: 'Norra', to: 'Södra', minutes: 15, gap: 5 },
      });
      expect(tx.calendarLessonTeacher.create).toHaveBeenCalledTimes(1);
    });

    it('leaves a CANCELLED lesson cancelled when a substitute is put on it through the API', async () => {
      // The UIs offer a vikarie on scheduled rows only; the API allows it on a
      // cancelled one. Neither the status nor the cause moves, so the
      // timplan's genomförd tid keeps counting the lesson as lost — the
      // school cancelled it, and a teacher row does not hold it.
      arrangeAssign({ status: 'CANCELLED', cancelCause: 'TEACHER_UNAVAILABLE' });

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      const writes = tx.calendarLesson.update.mock.calls.map(([query]) => (query as { data: object }).data);
      expect(writes).toEqual([{}]);
    });

    it('checks the substitute for overlap against other lessons that hold their time — scheduled or held, never cancelled', async () => {
      arrangeAssign();

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      expect(tx.calendarLesson.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            schoolId: testUser().schoolId,
            id: { not: LESSON_ID },
            status: { in: ['SCHEDULED', 'COMPLETED'] },
            startsAt: { lt: ENDS_AT },
            endsAt: { gt: STARTS_AT },
            teachers: { some: { teacherId: SUB_ID } },
          },
        }),
      );
    });

    it('stores the note only when one is provided', async () => {
      arrangeAssign();

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());
      expect(tx.calendarLesson.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: {} }),
      );

      await service.assignSubstitute(
        LESSON_ID,
        { teacherId: SUB_ID, note: 'Covering for illness' },
        testUser(),
      );
      expect(tx.calendarLesson.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: { note: 'Covering for illness' } }),
      );
    });

    it('notifies the class, the outgoing teacher and the substitute', async () => {
      arrangeAssign();

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      expect(realtime.notifyLessonChanged).toHaveBeenCalledWith(tx, LESSON_ID);
      // Vikarieplanering: the substitute is no longer in the class notice —
      // they get one notice of their own (the row below), not an English
      // class e-mail and a Swedish cover e-mail for one event.
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          schoolId: SCHOOL_ID,
          userIds: [STUDENT_ID, GUARDIAN_ID, TEACHER_ID],
          type: 'LESSON_SUBSTITUTE',
          email: {
            subject: 'Vikarie: Mathematics mån 10 aug 10:00',
            body: 'Mathematics mån 10 aug 10:00 har en vikarie.\n\nSe schemat i Rastra Schema.',
          },
        }),
      );
    });

    it('tells the substitute of their own cover, in Swedish, with group and room and no reason', async () => {
      arrangeAssign({ note: 'Sjuk' });
      tx.studentGroup.findUnique.mockResolvedValue({ name: '7A' });
      tx.room.findUnique.mockResolvedValue({ name: 'Sal 12' });
      tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      const own = notifications.notifyUsers.mock.calls
        .map(([, options]) => options as { userIds: string[]; meta: Record<string, unknown>; email: { subject: string; body: string } })
        .filter((options) => options.userIds.includes(SUB_ID));
      expect(own).toEqual([
        {
          schoolId: SCHOOL_ID,
          userIds: [SUB_ID],
          type: 'LESSON_SUBSTITUTE',
          meta: { subjectName: 'Mathematics', startsAt: STARTS_AT.toISOString(), cover: true, groupName: '7A', roomName: 'Sal 12' },
          email: {
            subject: 'Vikariepass: Mathematics mån 10 aug 10:00',
            body: 'Du är inbokad som vikarie: Mathematics, 7A, Sal 12, mån 10 aug 10:00.',
          },
        },
      ]);
      expect(JSON.stringify(own)).not.toMatch(/Sjuk|reason/i);
    });

    it('tells the substitute that the lesson’s own teacher left a note, and not what it says (Lektionslogg)', async () => {
      arrangeAssign();
      tx.studentGroup.findUnique.mockResolvedValue({ name: '7A' });
      tx.room.findUnique.mockResolvedValue({ name: 'Sal 12' });
      tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      // app.substitute_noted_lessons answers that the lesson has a note.
      const raw = tx.$queryRaw.getMockImplementation();
      tx.$queryRaw.mockImplementation((statement: unknown, ...rest: unknown[]) =>
        ((statement as { strings?: string[] }).strings ?? []).join('?').includes('app.substitute_noted_lessons(')
          ? Promise.resolve([{ id: LESSON_ID }])
          : (raw?.(statement, ...rest) ?? Promise.resolve([])),
      );

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      const own = notifications.notifyUsers.mock.calls
        .map(([, options]) => options as { userIds: string[]; meta: Record<string, unknown>; email: { body: string } })
        .find((options) => options.userIds.includes(SUB_ID))!;
      expect(own.email.body).toBe(
        'Du är inbokad som vikarie: Mathematics, 7A, Sal 12, mån 10 aug 10:00. Lektionens lärare har lämnat en notis till dig. Du läser den på lektionen i Rastra.',
      );
      expect(own.meta).toEqual({ subjectName: 'Mathematics', startsAt: STARTS_AT.toISOString(), cover: true, groupName: '7A', roomName: 'Sal 12' });
      expect(tx.lessonSubstituteNote.findUnique).not.toHaveBeenCalled();
    });

    it.each([
      ['unknown', null],
      ['inactive', { id: SUB_ID, role: 'TEACHER', isActive: false }],
      ['non-teacher', { id: SUB_ID, role: 'STUDENT', isActive: true }],
      // Administratör som lärare, beslut 4: being a substitute is not a thing the mark opens (a rektor or a planner as
      // vikarie is a question of who does the work, and the pool refuses them too: SP409). Pinned as a decision.
      ['teaching administrator', { id: SUB_ID, role: 'SCHOOL_ADMIN', teaches: true, isActive: true }],
    ])('rejects an %s substitute', async (_label, substitute) => {
      arrangeAssign();
      tx.user.findUnique.mockResolvedValue(substitute);

      await expect(
        service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()),
      ).rejects.toThrow('The substitute must be an active teacher.');
      expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
    });

    it('rejects a substitute who already teaches an overlapping lesson', async () => {
      arrangeAssign();
      tx.calendarLesson.findFirst.mockResolvedValue({ id: 'clashing-lesson' });

      await expect(
        service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()),
      ).rejects.toThrow(
        new ConflictException('The substitute already teaches another lesson at this time.'),
      );
      expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
      expect(tx.calendarLessonTeacher.create).not.toHaveBeenCalled();
    });

    it('the clash carries a code, so the board and the old page can say it in Swedish', async () => {
      arrangeAssign();
      tx.calendarLesson.findFirst.mockResolvedValue({ id: 'clashing-lesson' });

      const error = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'SUBSTITUTE_HAS_LESSON' });
    });

    it('refuses to reassign a completed lesson before looking anyone up', async () => {
      arrangeAssign({ status: 'COMPLETED' });

      await expect(
        service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()),
      ).rejects.toThrow('Completed lessons cannot be reassigned.');
      expect(tx.user.findUnique).not.toHaveBeenCalled();
    });

    it('404s on an unknown lesson', async () => {
      tx.calendarLesson.findUnique.mockResolvedValue(null);

      await expect(
        service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()),
      ).rejects.toThrow(NotFoundException);
    });
  });

  /*
   * Vikarieplanering: the assignment as the cover board builds on it — one
   * teacher replaced, an absent substitute refused, the decision recorded
   * when the leaver is away, the cover rules as warnings, the locks first,
   * and the board told after the commit.
   */
  describe('assignSubstitute and the cover board', () => {
    const CO_ID = 'abababab-abab-4bab-8bab-abababababab';
    const OLD_SUB = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
    let board: jest.Mock;

    const arrange = (teachers: { teacherId: string; role: string }[]) => {
      storeLesson({ teachers });
      tx.user.findUnique.mockImplementation(answerById([{ id: SUB_ID, role: 'TEACHER', isActive: true }]));
      tx.calendarLesson.findFirst.mockImplementation(answerFirst(null));
      tx.calendarLesson.update.mockImplementation(answerUpdate(baseLesson({ teachers })));
      board = jest.fn();
      (realtime as unknown as { notifyCoverBoardChanged: jest.Mock }).notifyCoverBoardChanged = board;
    };

    it('replacesTeacherId removes that teacher’s row alone and keeps the co-teacher', async () => {
      arrange([
        { teacherId: TEACHER_ID, role: 'LEAD' },
        { teacherId: CO_ID, role: 'ASSISTANT' },
      ]);

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID, replacesTeacherId: TEACHER_ID }, testUser());

      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({
        where: { calendarLessonId: LESSON_ID, teacherId: { in: [TEACHER_ID] } },
      });
      // The co-teacher is not told the class has a substitute: they are still on it.
      const classNotice = notifications.notifyUsers.mock.calls.find(([, options]) => options.userIds.includes(STUDENT_ID))!;
      expect(classNotice[1].userIds).toEqual([STUDENT_ID, GUARDIAN_ID, TEACHER_ID]);
    });

    it('refuses a replacesTeacherId who is not on the lesson, and a substitute already on it', async () => {
      arrange([{ teacherId: TEACHER_ID, role: 'LEAD' }]);
      await expect(
        service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID, replacesTeacherId: CO_ID }, testUser()),
      ).rejects.toMatchObject({ response: { code: 'REPLACED_TEACHER_NOT_ON_LESSON' } });

      arrange([{ teacherId: TEACHER_ID, role: 'LEAD' }, { teacherId: SUB_ID, role: 'ASSISTANT' }]);
      await expect(
        service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID, replacesTeacherId: TEACHER_ID }, testUser()),
      ).rejects.toMatchObject({ response: { code: 'SUBSTITUTE_ON_LESSON' } });
      expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses a substitute who is absent themself (SUBSTITUTE_IS_ABSENT) before writing anything', async () => {
      arrange([{ teacherId: TEACHER_ID, role: 'LEAD' }]);
      tx.teacherAbsence.findMany.mockResolvedValue([{ id: 'abs-sub', userId: SUB_ID, startsAt: STARTS_AT, endsAt: ENDS_AT }]);

      const error = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'SUBSTITUTE_IS_ABSENT' });
      expect(tx.calendarLessonTeacher.deleteMany).not.toHaveBeenCalled();
    });

    it('records the decision when the leaver is absent — a wiped co-teacher in it too, so an undo restores both', async () => {
      arrange([
        { teacherId: TEACHER_ID, role: 'LEAD' },
        { teacherId: CO_ID, role: 'ASSISTANT' },
      ]);
      tx.teacherAbsence.findMany.mockResolvedValue([{ id: 'abs-1', userId: TEACHER_ID, startsAt: STARTS_AT, endsAt: ENDS_AT }]);

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      expect(tx.calendarLessonTeacher.deleteMany).toHaveBeenCalledWith({ where: { calendarLessonId: LESSON_ID } });
      expect(tx.teacherAbsenceCover.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          absenceId: 'abs-1',
          calendarLessonId: LESSON_ID,
          absentTeacherId: TEACHER_ID,
          decision: 'SUBSTITUTE',
          substituteId: SUB_ID,
          removedTeachers: [
            { teacherId: TEACHER_ID, role: 'LEAD' },
            { teacherId: CO_ID, role: 'ASSISTANT' },
          ],
        }),
      });
    });

    it('asks for the absences of the substitute and of everyone who leaves, in one read', async () => {
      arrange([
        { teacherId: TEACHER_ID, role: 'LEAD' },
        { teacherId: CO_ID, role: 'ASSISTANT' },
      ]);

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      expect(tx.teacherAbsence.findMany).toHaveBeenCalledTimes(1);
      expect(tx.teacherAbsence.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ status: 'ACTIVE', userId: { in: [SUB_ID, TEACHER_ID, CO_ID] } }) }),
      );
    });

    it('writes no decision when nobody leaving is absent — the old behaviour', async () => {
      arrange([{ teacherId: TEACHER_ID, role: 'LEAD' }]);

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      expect(tx.teacherAbsenceCover.create).not.toHaveBeenCalled();
      expect(tx.teacherAbsenceCover.update).not.toHaveBeenCalled();
    });

    it('a substitute replaced is told the cover is withdrawn, and the decision naming them moves on', async () => {
      arrange([{ teacherId: OLD_SUB, role: 'SUBSTITUTE' }]);
      tx.teacherAbsenceCover.findMany.mockResolvedValue([
        {
          id: 'dec-1',
          absenceId: 'abs-1',
          calendarLessonId: LESSON_ID,
          absentTeacherId: TEACHER_ID,
          removedTeachers: [{ teacherId: TEACHER_ID, role: 'LEAD' }],
          decision: 'SUBSTITUTE',
          substituteId: OLD_SUB,
          previousNote: null,
          decidedAt: STARTS_AT,
        },
      ]);

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID, replacesTeacherId: OLD_SUB }, testUser());

      expect(tx.teacherAbsenceCover.update).toHaveBeenCalledWith({ where: { id: 'dec-1' }, data: { substituteId: SUB_ID } });
      const types = notifications.notifyUsers.mock.calls.map(([, options]) => [options.type, options.userIds]);
      expect(types).toContainEqual(['LESSON_COVER_WITHDRAWN', [OLD_SUB]]);
      // …and not also the class notice as an "outgoing teacher".
      expect(types).toContainEqual(['LESSON_SUBSTITUTE', [STUDENT_ID, GUARDIAN_ID]]);
    });

    it('answers the cover rules a manual pick breaks as warnings, never refusals', async () => {
      arrange([{ teacherId: TEACHER_ID, role: 'LEAD' }]);
      tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      // 10:00–11:00 in Stockholm; the substitute closed 09:00–12:00 that day.
      tx.availabilityConstraint.findMany.mockResolvedValue([
        {
          id: 'c1',
          userId: SUB_ID,
          startTime: new Date('1970-01-01T09:00:00.000Z'),
          endTime: new Date('1970-01-01T12:00:00.000Z'),
          type: 'UNAVAILABLE',
          reason: 'Sjukskriven',
        },
      ]);

      const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      expect(result.warnings).toEqual([{ code: 'COVER_TEACHER_UNAVAILABLE', params: {} }]);
      expect(JSON.stringify(result)).not.toContain('Sjukskriven');
      expect(tx.calendarLessonTeacher.create).toHaveBeenCalledTimes(1);
    });

    /*
     * Lärarens dag: the daily cap and the post's deltid in days are warnings
     * a manual pick gets, as the lunch is. The days name their figure only to
     * a reader with HR-läs, and the post they were read off is recorded when
     * they fire — and only then.
     */
    describe('the daily cap and the deltid in days', () => {
      const arrangeDay = (maxTeachingDaysPerWeek: number | null) => {
        arrange([{ teacherId: TEACHER_ID, role: 'LEAD' }]);
        tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
        // The lesson's year, so the post is read; the behörighet question off.
        tx.academicYear.findFirst.mockImplementation(answerFirst({ id: 'year-1', isActive: true, predecessorId: null }));
        tx.staffingPolicy.findUnique.mockResolvedValue({
          qualificationMode: 'OFF',
          overAllocationMode: 'OFF',
          overAllocationTolerancePercent: 10,
          fullTimeTeachingMinutesPerWeek: null,
          unstaffedGeneration: 'ALLOW',
        });
        // A cap of 30 minutes: the 60-minute cover alone is over it.
        tx.teacherWorkRule.findMany.mockImplementation(
          answerRows([
            {
              userId: SUB_ID,
              lunchMinutes: null,
              lunchStartTime: null,
              lunchEndTime: null,
              minDailyRestMinutes: null,
              maxTeachingMinutesPerDay: 30,
              preferredFreeDayOfWeek: null,
            },
          ]),
        );
        tx.teacherEmployment.findMany.mockImplementation(
          answerRows([
            {
              userId: SUB_ID,
              employmentPercent: 40,
              reductionPercent: 0,
              contractKind: 'FERIE',
              teachingTargetMinutesPerWeek: null,
              signature: null,
              maxTeachingDaysPerWeek,
            },
          ]),
        );
        // The lesson is on Monday 10 August; the substitute teaches that
        // Tuesday and Wednesday. The day's own read finds nothing.
        tx.calendarLessonTeacher.findMany.mockImplementation((query: Query) =>
          answerRows(
            (query.where?.calendarLesson as Row | undefined)?.status
              ? [
                  { teacherId: SUB_ID, calendarLesson: { date: new Date('2026-08-11T00:00:00.000Z') } },
                  { teacherId: SUB_ID, calendarLesson: { date: new Date('2026-08-12T00:00:00.000Z') } },
                ]
              : [],
          )(query),
        );
      };

      it('names the cap and the days to a reader with HR-läs, and records the post the days were read off', async () => {
        arrangeDay(2);

        const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

        expect(result.warnings).toEqual([
          { code: 'COVER_EXCEEDS_DAILY_CAP', params: { minutes: 30 } },
          { code: 'COVER_BEYOND_WORK_DAYS', params: { days: 2 } },
        ]);
        expect(tx.calendarLessonTeacher.create).toHaveBeenCalledTimes(1);
        expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: null, ids: [SUB_ID] }]);
      });

      it('says the days without their figure to a reader without HR-läs, and records the read all the same', async () => {
        arrangeDay(2);

        const result = await service.assignSubstitute(
          LESSON_ID,
          { teacherId: SUB_ID },
          testUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false, channel: 'WEB' }),
        );

        expect(result.warnings).toEqual([
          { code: 'COVER_EXCEEDS_DAILY_CAP', params: { minutes: 30 } },
          { code: 'COVER_BEYOND_WORK_DAYS_HIDDEN', params: {} },
        ]);
        expect(JSON.stringify(result)).not.toContain('"days"');
        expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [SUB_ID] }]);
      });

      it('a post with room for the day, or with no limit, warns of the cap alone, asks no week and records nothing', async () => {
        for (const limit of [3, null]) {
          arrangeDay(limit);
          tx.$executeRaw.mockClear();
          tx.calendarLessonTeacher.findMany.mockClear();

          const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

          expect(result.warnings).toEqual([{ code: 'COVER_EXCEEDS_DAILY_CAP', params: { minutes: 30 } }]);
          expect(recordedReads(tx)).toEqual([]);
          // The day's own read, and the week's only where the post has a limit.
          expect(tx.calendarLessonTeacher.findMany).toHaveBeenCalledTimes(limit === null ? 1 : 2);
        }
      });
    });

    /*
     * Sammanhängande undervisning, a limit of the post like the days: the
     * stretch the cover lands in, against the substitute's lessons of the
     * date. A warning with its figures to a reader with HR-läs and without
     * them to anybody else; the post it was read off is recorded when it
     * fires, masked or not, and when nothing fires there is no statement
     * more than the post's one.
     */
    describe('the limit for teaching in a row', () => {
      /** The substitute's 08:00–10:00 (local) lesson, and a post of `max` minutes in a row with `pause` free. */
      const arrangeStretch = (max: number, pause: number, until = '2026-08-10T08:00:00.000Z') => {
        arrange([{ teacherId: TEACHER_ID, role: 'LEAD' }]);
        tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
        // The lesson's year, so the post is read; the behörighet question off.
        tx.academicYear.findFirst.mockImplementation(answerFirst({ id: 'year-1', isActive: true, predecessorId: null }));
        tx.staffingPolicy.findUnique.mockResolvedValue({
          qualificationMode: 'OFF',
          overAllocationMode: 'OFF',
          overAllocationTolerancePercent: 10,
          fullTimeTeachingMinutesPerWeek: null,
          unstaffedGeneration: 'ALLOW',
        });
        tx.teacherEmployment.findMany.mockImplementation(
          answerRows([
            {
              userId: SUB_ID,
              employmentPercent: 100,
              reductionPercent: 0,
              contractKind: 'FERIE',
              teachingTargetMinutesPerWeek: null,
              signature: null,
              maxTeachingDaysPerWeek: null,
              maxConsecutiveTeachingMinutes: max,
              consecutiveBreakMinutes: pause,
            },
          ]),
        );
        tx.calendarLessonTeacher.findMany.mockImplementation((query: Query) =>
          answerRows(
            query.where?.teacherId
              ? [
                  {
                    teacherId: SUB_ID,
                    calendarLesson: {
                      id: 'their-own',
                      date: new Date('2026-08-10T00:00:00.000Z'),
                      startsAt: new Date('2026-08-10T06:00:00.000Z'),
                      endsAt: new Date(until),
                      status: 'SCHEDULED',
                      cancelCause: null,
                      studentGroupId: 'other-group',
                      subjectId: 'other-subject',
                      roomId: null,
                    },
                  },
                ]
              : [],
          )(query),
        );
      };

      it('names the stretch and its free time to a reader with HR-läs, and records the post the limit was read off', async () => {
        // 08:00–10:00 and the cover 10:00–11:00: 180 minutes in a row on 137.
        arrangeStretch(137, 43);

        const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

        expect(result.warnings).toEqual([{ code: 'COVER_EXCEEDS_CONSECUTIVE_TEACHING', params: { minutes: 137, breakMinutes: 43 } }]);
        expect(tx.calendarLessonTeacher.create).toHaveBeenCalledTimes(1);
        expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: null, ids: [SUB_ID] }]);
        // The limit comes with the post's one statement and the cap with the work rule's: no statement of its own.
        expect(tx.teacherWorkRule.findMany).toHaveBeenCalledTimes(1);
        expect(tx.teacherEmployment.findMany).toHaveBeenCalledTimes(1);
      });

      it('says it without a figure to a reader without HR-läs, not one number in the response, and records the read all the same', async () => {
        arrangeStretch(137, 43);

        const result = await service.assignSubstitute(
          LESSON_ID,
          { teacherId: SUB_ID },
          testUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false, channel: 'WEB' }),
        );

        expect(result.warnings).toEqual([{ code: 'COVER_EXCEEDS_CONSECUTIVE_TEACHING_HIDDEN', params: {} }]);
        expect(tx.calendarLessonTeacher.create).toHaveBeenCalledTimes(1);
        const told = JSON.stringify(result);
        expect(told).not.toMatch(/137|\b43\b|breakMinutes/);
        expect(told).not.toContain('"COVER_EXCEEDS_CONSECUTIVE_TEACHING"');
        expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [SUB_ID] }]);
      });

      it('the days and the stretch together are one read of the post, recorded once', async () => {
        arrangeStretch(137, 43);
        // The same post allows two days, and the substitute already teaches two others that week.
        tx.teacherEmployment.findMany.mockImplementation(
          answerRows([
            {
              userId: SUB_ID,
              employmentPercent: 40,
              reductionPercent: 0,
              contractKind: 'FERIE',
              teachingTargetMinutesPerWeek: null,
              signature: null,
              maxTeachingDaysPerWeek: 2,
              maxConsecutiveTeachingMinutes: 137,
              consecutiveBreakMinutes: 43,
            },
          ]),
        );
        const stretchRows = tx.calendarLessonTeacher.findMany.getMockImplementation()!;
        tx.calendarLessonTeacher.findMany.mockImplementation((query: Query) =>
          (query.where?.calendarLesson as Row | undefined)?.status
            ? answerRows([
                { teacherId: SUB_ID, calendarLesson: { date: new Date('2026-08-11T00:00:00.000Z') } },
                { teacherId: SUB_ID, calendarLesson: { date: new Date('2026-08-12T00:00:00.000Z') } },
              ])(query)
            : stretchRows(query),
        );

        const result = await service.assignSubstitute(
          LESSON_ID,
          { teacherId: SUB_ID },
          testUser({ adminProfile: 'SCHEMALAGGARE', hrRead: false, channel: 'WEB' }),
        );

        expect(result.warnings).toEqual([
          { code: 'COVER_EXCEEDS_CONSECUTIVE_TEACHING_HIDDEN', params: {} },
          { code: 'COVER_BEYOND_WORK_DAYS_HIDDEN', params: {} },
        ]);
        expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: [SUB_ID] }]);
      });

      it('a gap of exactly the free time is a break, and the stretch exactly at the limit is fine: nothing said, nothing recorded', async () => {
        // 08:00–09:30 and the cover at 10:00: half an hour free, then 60 minutes.
        arrangeStretch(90, 30, '2026-08-10T07:30:00.000Z');
        await expect(service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser())).resolves.toMatchObject({ warnings: [] });
        expect(recordedReads(tx)).toEqual([]);

        // Five minutes short of the break, they are one stretch of 180 minutes.
        arrangeStretch(90, 30, '2026-08-10T07:35:00.000Z');
        const result = await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());
        expect(result.warnings).toEqual([{ code: 'COVER_EXCEEDS_CONSECUTIVE_TEACHING', params: { minutes: 90, breakMinutes: 30 } }]);
      });

      it('a limit left on the work rule (a row an older read returned) is no limit: only the post’s counts', async () => {
        arrangeStretch(137, 43);
        tx.teacherEmployment.findMany.mockImplementation(answerRows([]));
        tx.teacherWorkRule.findMany.mockImplementation(
          answerRows([{ userId: SUB_ID, maxTeachingMinutesPerDay: null, maxConsecutiveTeachingMinutes: 90, consecutiveBreakMinutes: 30 }]),
        );

        await expect(service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser())).resolves.toMatchObject({ warnings: [] });
        expect(recordedReads(tx)).toEqual([]);
      });
    });

    it('enters the publication lock first, then holds the absent people\'s rows, then locks the lesson, then the substitute, before any check', async () => {
      arrange([{ teacherId: TEACHER_ID, role: 'LEAD' }]);
      const order: string[] = [];
      tx.$queryRaw = jest.fn().mockImplementation((sql: { sql: string }) => {
        order.push(sql.sql.includes('enter_grundschema_write') ? 'publication' : 'raw');
        return Promise.resolve([]);
      });
      tx.$executeRaw = jest.fn().mockImplementation((sql: { sql: string }) => {
        order.push(sql.sql.includes('UNION SELECT v FROM unnest') ? 'people' : sql.sql.includes('FOR KEY SHARE') ? 'absent' : sql.sql.includes('FOR UPDATE') ? 'lesson' : 'teacher');
        return Promise.resolve(1);
      });
      tx.calendarLesson.findFirst.mockImplementation((query: Query) => {
        order.push('clash');
        return answerFirst(null)(query);
      });

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());

      // The people's locks (the substitute's among them), then the absent people and their absences (lockAbsent), then the lesson, then the substitute.
      expect(order.slice(0, 7)).toEqual(['publication', 'people', 'absent', 'absent', 'lesson', 'teacher', 'clash']);
    });

    it('tells the cover board the lesson’s day changed, after the commit', async () => {
      arrange([{ teacherId: TEACHER_ID, role: 'LEAD' }]);

      await service.assignSubstitute(LESSON_ID, { teacherId: SUB_ID }, testUser());
      await service.cancel(LESSON_ID, {}, testUser());

      expect(board).toHaveBeenCalledWith(SCHOOL_ID, '2026-08-10', '2026-08-10');
      expect(board).toHaveBeenCalledTimes(2);
    });
  });

  describe('suggestSubstitutes and the cover rules', () => {
    it('drops a teacher the hard rules exclude — a duty slot at that time — and keeps the shape', async () => {
      const FREE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const DUTY = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      storeLesson();
      tx.teacherSubjectQualification.count.mockResolvedValue(0);
      tx.teachingRequirement.findMany.mockResolvedValue([
        { teacherId: FREE, coTeacherId: DUTY, studentGroupId: GROUP_ID },
      ]);
      tx.user.findMany.mockResolvedValue([{ id: FREE }, { id: DUTY }]);
      tx.calendarLesson.findFirst.mockImplementation(answerFirst(null));
      tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      tx.studentGroup.findUnique.mockResolvedValue({ academicYearId: 'year-1' });
      tx.availabilityConstraint.findMany.mockResolvedValue([
        {
          id: 'slot',
          userId: DUTY,
          startTime: new Date('1970-01-01T10:00:00.000Z'),
          endTime: new Date('1970-01-01T10:30:00.000Z'),
          type: 'UNAVAILABLE',
        },
      ]);
      tx.teacherDutySlot.findMany.mockResolvedValue([
        { availabilityConstraintId: 'slot', teacherDuty: { label: 'Rastvakt', academicYearId: 'year-1', validFrom: null, validTo: null } },
      ]);

      await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
        { teacherId: FREE, isPrimary: true, qualificationKind: null },
      ]);
    });

    it('drops a shared teacher who is at another school then', async () => {
      const FREE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const AWAY = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      storeLesson();
      tx.teacherSubjectQualification.count.mockResolvedValue(0);
      tx.teachingRequirement.findMany.mockResolvedValue([{ teacherId: FREE, coTeacherId: AWAY, studentGroupId: GROUP_ID }]);
      tx.user.findMany.mockResolvedValue([{ id: FREE }, { id: AWAY }]);
      tx.calendarLesson.findFirst.mockImplementation(answerFirst(null));
      tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      tx.studentGroup.findUnique.mockResolvedValue({ academicYearId: 'year-1' });
      const usual = tx.$queryRaw.getMockImplementation();
      tx.$queryRaw.mockImplementation(async (statement: unknown) =>
        ((statement as { strings?: string[] }).strings ?? []).join('?').includes('app.shared_teacher_day(')
          ? [{ date: '2026-08-10', teacher_id: AWAY, school: 'Norraskolan', start_time: new Date('1970-01-01T00:00:00Z'), end_time: new Date('1970-01-01T23:00:00Z'), travel_minutes: null }]
          : usual?.(statement),
      );

      await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
        { teacherId: FREE, isPrimary: true, qualificationKind: null },
      ]);
    });

    it('drops a part-timer whose deltid in days the lesson would break, silently: no reason, no läslogg row', async () => {
      const FREE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const PART = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      storeLesson();
      tx.teacherSubjectQualification.count.mockResolvedValue(0);
      tx.teachingRequirement.findMany.mockResolvedValue([{ teacherId: FREE, coTeacherId: PART, studentGroupId: GROUP_ID }]);
      tx.user.findMany.mockResolvedValue([{ id: FREE }, { id: PART }]);
      tx.calendarLesson.findFirst.mockImplementation(answerFirst(null));
      tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      tx.studentGroup.findUnique.mockResolvedValue({ academicYearId: 'year-1' });
      // One day a week, and that day is Wednesday; the lesson is on Monday.
      tx.teacherEmployment.findMany.mockResolvedValue([
        { userId: PART, employmentPercent: 20, reductionPercent: 0, contractKind: 'FERIE', teachingTargetMinutesPerWeek: null, signature: null, maxTeachingDaysPerWeek: 1 },
      ]);
      tx.calendarLessonTeacher.findMany.mockImplementation((query: Query) =>
        Promise.resolve(
          (query.where?.calendarLesson as Row | undefined)?.status
            ? [{ teacherId: PART, calendarLesson: { date: new Date('2026-08-12T00:00:00.000Z') } }]
            : [],
        ),
      );

      await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
        { teacherId: FREE, isPrimary: true, qualificationKind: null },
      ]);
      expect(recordedReads(tx)).toEqual([]);
    });

    it('drops a teacher whose stretch of teaching the lesson would make too long, silently', async () => {
      const FREE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const TIRED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      storeLesson();
      tx.teacherSubjectQualification.count.mockResolvedValue(0);
      tx.teachingRequirement.findMany.mockResolvedValue([{ teacherId: FREE, coTeacherId: TIRED, studentGroupId: GROUP_ID }]);
      tx.user.findMany.mockResolvedValue([{ id: FREE }, { id: TIRED }]);
      tx.calendarLesson.findFirst.mockImplementation(answerFirst(null));
      tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      tx.studentGroup.findUnique.mockResolvedValue({ academicYearId: 'year-1' });
      // Two hours in a row at most on the post, and a lesson 08:00–10:00 right before the cover (10:00–11:00).
      tx.teacherEmployment.findMany.mockResolvedValue([
        {
          userId: TIRED,
          employmentPercent: 100,
          reductionPercent: 0,
          contractKind: 'FERIE',
          teachingTargetMinutesPerWeek: null,
          signature: null,
          maxConsecutiveTeachingMinutes: 120,
          consecutiveBreakMinutes: 30,
        },
      ]);
      tx.calendarLessonTeacher.findMany.mockResolvedValue([
        {
          teacherId: TIRED,
          calendarLesson: {
            id: 'their-own',
            date: new Date('2026-08-10T00:00:00.000Z'),
            startsAt: new Date('2026-08-10T06:00:00.000Z'),
            endsAt: STARTS_AT,
            status: 'SCHEDULED',
            cancelCause: null,
            studentGroupId: 'g',
            subjectId: 's',
            roomId: null,
          },
        },
      ]);

      await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
        { teacherId: FREE, isPrimary: true, qualificationKind: null },
      ]);
      expect(recordedReads(tx)).toEqual([]);
    });
  });

  describe('changeRoom', () => {
    const arrangeMove = (overrides: Record<string, unknown> = {}) => {
      storeLesson(overrides);
      tx.room.findUnique.mockImplementation(answerById([{ id: NEW_ROOM_ID }]));
      tx.calendarLesson.findFirst.mockImplementation(answerFirst(null));
      tx.roomBooking.findFirst.mockImplementation(answerFirst(null));
      tx.calendarLesson.update.mockImplementation(answerUpdate(baseLesson(overrides)));
    };

    it('changeRoomIn changes the room in the transaction it is given, opens none, and says nothing to the board until the caller does; a room that is already the lesson’s says nothing at all', async () => {
      arrangeMove();
      const notifyBoard = jest.fn();
      (service as unknown as { realtime: { notifyCoverBoardChanged: jest.Mock } }).realtime.notifyCoverBoardChanged = notifyBoard;
      const done = await service.changeRoomIn(tx as never, LESSON_ID, { roomId: NEW_ROOM_ID });
      expect(done.updated).toEqual({ id: LESSON_ID, status: 'SCHEDULED', note: null });
      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(notifyBoard).not.toHaveBeenCalled();
      done.announce();
      expect(notifyBoard).toHaveBeenCalledTimes(1);
      tx.calendarLesson.update.mockClear();
      const same = await service.changeRoomIn(tx as never, LESSON_ID, { roomId: ROOM_ID });
      expect(tx.calendarLesson.update).not.toHaveBeenCalled();
      same.announce();
      expect(notifyBoard).toHaveBeenCalledTimes(1);
    });

    it('changeRoomIn leaves the broadcast of the lesson to its caller when it is asked to, and makes it in the transaction otherwise (as changeRoom always did)', async () => {
      arrangeMove();
      await service.changeRoomIn(tx as never, LESSON_ID, { roomId: NEW_ROOM_ID }, { broadcastLesson: false });
      expect(realtime.notifyLessonChanged).not.toHaveBeenCalled();
      arrangeMove();
      await service.changeRoomIn(tx as never, LESSON_ID, { roomId: NEW_ROOM_ID });
      expect(realtime.notifyLessonChanged).toHaveBeenCalledWith(tx, LESSON_ID);
    });

    // A move for the day with another room is a change of room too (A4b), and a move back to the room it had empties the column.
    it.each([
      ['another room remembers the one it stood in', null, NEW_ROOM_ID, ROOM_ID],
      ['the room it was changed from is no change any more', NEW_ROOM_ID, ROOM_ID, null],
    ])('moveIn: %s', async (_what, from, to, remembered) => {
      const at = new Date('2026-08-10T08:00:00.000Z');
      const lesson = { id: LESSON_ID, note: null, date: at, startsAt: at, endsAt: at, roomId: from === null ? ROOM_ID : from, roomChangedFromId: from === null ? null : ROOM_ID, movedFromDate: null, movedFromStartsAt: null, movedFromEndsAt: null, movedFromRoomId: null };
      await service.moveIn(tx as never, lesson, { date: '2026-08-10', startsAt: at, endsAt: at, roomId: to });
      expect(tx.calendarLesson.update).toHaveBeenLastCalledWith({ where: { id: LESSON_ID }, data: expect.objectContaining({ roomId: to, roomChangedFromId: remembered }) });
    });

    it('moves the lesson to a free room and notifies the audience', async () => {
      arrangeMove();
      const user = testUser();

      await expect(
        service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, user),
      ).resolves.toEqual({ id: LESSON_ID, status: 'SCHEDULED', note: null });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.calendarLesson.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: LESSON_ID },
          // Where it stood is kept: the week says "Ny sal".
          data: { roomId: NEW_ROOM_ID, roomChangedFromId: ROOM_ID },
        }),
      );
      expect(realtime.notifyLessonChanged).toHaveBeenCalledWith(tx, LESSON_ID);
      // The class and the lesson's own teachers, told what moved and when.
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, {
        schoolId: SCHOOL_ID,
        userIds: [STUDENT_ID, GUARDIAN_ID, TEACHER_ID],
        children: new Map(),
        type: 'LESSON_ROOM_CHANGED',
        meta: { subjectName: 'Mathematics', startsAt: '2026-08-10T08:00:00.000Z' },
        email: {
          subject: 'Ändrad sal: Mathematics mån 10 aug 10:00',
          body: 'Salen för Mathematics mån 10 aug 10:00 har ändrats.\n\nSe schemat i Rastra Schema.',
        },
      });
    });

    it('excludes the lesson itself from the clash check and only counts APPROVED bookings', async () => {
      arrangeMove();

      await service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser());

      expect(tx.calendarLesson.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            schoolId: SCHOOL_ID,
            id: { not: LESSON_ID },
            status: 'SCHEDULED',
            roomId: NEW_ROOM_ID,
            startsAt: { lt: ENDS_AT },
            endsAt: { gt: STARTS_AT },
          },
        }),
      );
      // PENDING self-service bookings do not block a lesson move.
      expect(tx.roomBooking.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            roomId: NEW_ROOM_ID,
            status: 'APPROVED',
            startsAt: { lt: ENDS_AT },
            endsAt: { gt: STARTS_AT },
          },
        }),
      );
    });

    it('is a silent no-op when the room is unchanged and no note is given', async () => {
      arrangeMove({ note: 'unchanged' });

      await expect(
        service.changeRoom(LESSON_ID, { roomId: ROOM_ID }, testUser()),
      ).resolves.toEqual({ id: LESSON_ID, status: 'SCHEDULED', note: 'unchanged' });

      expect(tx.calendarLesson.update).not.toHaveBeenCalled();
      expect(realtime.notifyLessonChanged).not.toHaveBeenCalled();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('same room with a note is not a no-op and records the note', async () => {
      arrangeMove();
      tx.room.findUnique.mockResolvedValue({ id: ROOM_ID });

      await service.changeRoom(
        LESSON_ID,
        { roomId: ROOM_ID, note: 'Projector broken' },
        testUser(),
      );

      expect(tx.calendarLesson.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { roomId: ROOM_ID, roomChangedFromId: null, note: 'Projector broken' },
        }),
      );
      // The row changed, so the screens are told; no room changed, so nobody is sent a notice of one.
      expect(realtime.notifyLessonChanged).toHaveBeenCalledWith(tx, LESSON_ID);
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('clears the room without running any availability checks', async () => {
      arrangeMove();

      await service.changeRoom(LESSON_ID, { roomId: null }, testUser());

      expect(tx.calendarLesson.update).toHaveBeenCalledWith(
        // Nothing is drawn without a room; where it stood is still kept.
        expect.objectContaining({ data: { roomId: null, roomChangedFromId: ROOM_ID } }),
      );
      expect(tx.room.findUnique).not.toHaveBeenCalled();
      expect(tx.calendarLesson.findFirst).not.toHaveBeenCalled();
      expect(tx.roomBooking.findFirst).not.toHaveBeenCalled();
    });

    it('rejects an unknown target room', async () => {
      arrangeMove();
      tx.room.findUnique.mockResolvedValue(null);

      await expect(
        service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser()),
      ).rejects.toThrow('Room not found.');
      expect(tx.calendarLesson.update).not.toHaveBeenCalled();
    });

    it('rejects a room held by another scheduled lesson', async () => {
      arrangeMove();
      tx.calendarLesson.findFirst.mockResolvedValue({ id: 'other-lesson' });

      await expect(
        service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser()),
      ).rejects.toThrow('That room is already booked by another lesson at this time.');
      expect(tx.calendarLesson.update).not.toHaveBeenCalled();
    });

    describe('a shared room (Delade salar)', () => {
      // The lesson (GROUP_ID, two pupils) moves into NEW_ROOM_ID, where another
      // class (two pupils) already stands at the same hour.
      const OTHER_ID = 'other-lesson';
      const OTHER_GROUP = '99999999-9999-4999-8999-999999999991';
      const arrangeShared = (
        mode: 'OFF' | 'SOFT' | 'HARD' | null,
        room: { canBeShared: boolean; capacity: number | null } | null,
        pupils: Array<{ id: string; studentGroupId: string }> = [
          { id: 'a1', studentGroupId: GROUP_ID },
          { id: 'a2', studentGroupId: GROUP_ID },
          { id: 'b1', studentGroupId: OTHER_GROUP },
          { id: 'b2', studentGroupId: OTHER_GROUP },
        ],
      ) => {
        arrangeMove();
        tx.calendarLesson.findFirst.mockResolvedValue({ id: OTHER_ID });
        tx.lunchSetting.findUnique.mockResolvedValue(mode === null ? null : { placementSharedMode: mode });
        tx.room.findMany.mockImplementation((query: Query = {}) =>
          Promise.resolve(room !== null && query.where?.canBeShared ? [{ id: NEW_ROOM_ID, ...room }] : []),
        );
        const lessonRow = (id: string, studentGroupId: string) => ({
          id,
          startsAt: STARTS_AT,
          endsAt: ENDS_AT,
          subjectId: SUBJECT_ID,
          studentGroupId,
          extraGroups: [],
        });
        tx.calendarLesson.findMany.mockResolvedValue([lessonRow(LESSON_ID, GROUP_ID), lessonRow(OTHER_ID, OTHER_GROUP)]);
        tx.user.findMany.mockImplementation((query: Query = {}) =>
          Promise.resolve(pupils.filter((pupil) => query.where?.studentGroupId?.in?.includes(pupil.studentGroupId))),
        );
      };
      const REFUSED = 'That room is already booked by another lesson at this time.';

      it('moves the lesson into a room that holds both classes’ pupils', async () => {
        arrangeShared('HARD', { canBeShared: true, capacity: 4 });

        await expect(service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser())).resolves.toEqual({
          id: LESSON_ID,
          status: 'SCHEDULED',
          note: null,
        });
        expect(tx.lunchSetting.findUnique).toHaveBeenCalledWith({
          where: { schoolId: SCHOOL_ID },
          select: { placementSharedMode: true },
        });
        // The lesson itself and the others in the room over its hours, in one read.
        expect(tx.calendarLesson.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              schoolId: SCHOOL_ID,
              OR: [
                { id: LESSON_ID },
                {
                  id: { not: LESSON_ID },
                  status: 'SCHEDULED',
                  roomId: NEW_ROOM_ID,
                  startsAt: { lt: ENDS_AT },
                  endsAt: { gt: STARTS_AT },
                },
              ],
            },
          }),
        );
      });

      it('refuses it when their pupils together do not fit', async () => {
        arrangeShared('SOFT', { canBeShared: true, capacity: 3 });

        await expect(service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser())).rejects.toThrow(REFUSED);
        expect(tx.calendarLesson.update).not.toHaveBeenCalled();
      });

      it('refuses it as before for a room not marked, without a capacity, or with the rule off or never written', async () => {
        for (const [mode, room] of [
          ['HARD', null],
          ['HARD', { canBeShared: true, capacity: null }],
          ['OFF', { canBeShared: true, capacity: 100 }],
          [null, { canBeShared: true, capacity: 100 }],
        ] as const) {
          arrangeShared(mode, room);
          await expect(service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser())).rejects.toThrow(REFUSED);
        }
        expect(tx.calendarLesson.update).not.toHaveBeenCalled();
      });

      it('refuses it while the pupils of a class are unknown: no seat is promised on a guess', async () => {
        arrangeShared('HARD', { canBeShared: true, capacity: 100 }, [{ id: 'a1', studentGroupId: GROUP_ID }]);

        await expect(service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser())).rejects.toThrow(REFUSED);
      });

      it('still refuses a room an approved booking holds, whatever the seats', async () => {
        arrangeShared('HARD', { canBeShared: true, capacity: 100 });
        tx.roomBooking.findFirst.mockResolvedValue({ id: 'approved-booking' });

        await expect(service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser())).rejects.toThrow(
          'That room is reserved by an approved booking at this time.',
        );
      });
    });

    it('rejects a room reserved by an approved self-service booking', async () => {
      arrangeMove();
      tx.roomBooking.findFirst.mockResolvedValue({ id: 'approved-booking' });

      await expect(
        service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser()),
      ).rejects.toThrow('That room is reserved by an approved booking at this time.');
      expect(tx.calendarLesson.update).not.toHaveBeenCalled();
    });

    it('refuses to change a completed lesson', async () => {
      arrangeMove({ status: 'COMPLETED' });

      await expect(
        service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser()),
      ).rejects.toThrow('Completed lessons cannot be changed.');
    });

    it('404s on an unknown lesson', async () => {
      tx.calendarLesson.findUnique.mockResolvedValue(null);

      await expect(
        service.changeRoom(LESSON_ID, { roomId: NEW_ROOM_ID }, testUser()),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('suggestSubstitutes', () => {
    const PRIMARY_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const OTHER_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const CO_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const OTHER_GROUP_ID = '12121212-1212-4212-8212-121212121212';

    beforeEach(() => {
      // A school that has recorded no behörighet at all: the picker runs on
      // the requirement heuristic alone, exactly as it did before the table
      // existed. The tests below that are about qualifications say so.
      tx.teacherSubjectQualification.count.mockResolvedValue(0);
    });

    it('ranks class-and-subject teachers first, drops assigned and busy ones', async () => {
      storeLesson();
      tx.teachingRequirement.findMany.mockImplementation(answerRows([
        // Teaches this exact class+subject → primary.
        { teacherId: PRIMARY_ID, coTeacherId: null, studentGroupId: GROUP_ID },
        // Teaches the subject elsewhere → fallbacks (incl. the co-teacher).
        { teacherId: OTHER_ID, coTeacherId: CO_ID, studentGroupId: OTHER_GROUP_ID },
        // Already assigned to this lesson → never suggested.
        { teacherId: TEACHER_ID, coTeacherId: null, studentGroupId: GROUP_ID },
      ]));
      tx.user.findMany.mockResolvedValue([
        { id: OTHER_ID },
        { id: PRIMARY_ID },
        { id: CO_ID },
      ]);
      // CO_ID is busy at the lesson's time; everyone else is free.
      tx.calendarLesson.findFirst.mockImplementation((query: Query) =>
        answerFirst(query.where?.teachers.some.teacherId === CO_ID ? { id: 'clash' } : null)(
          query,
        ),
      );
      const user = testUser();

      await expect(service.suggestSubstitutes(LESSON_ID, user)).resolves.toEqual([
        { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
        { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
      ]);

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.teachingRequirement.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { subjectId: SUBJECT_ID } }),
      );
      // Exactly TEACHER, and not teacherWhere(): a teaching administrator is no suggestion (Administratör som lärare,
      // beslut 4, the cover steps stay the teachers').
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: [PRIMARY_ID, OTHER_ID, CO_ID] },
          role: 'TEACHER',
          isActive: true,
        },
        select: { id: true },
      });
      // The already-assigned teacher must not even be queried.
      const queried = tx.user.findMany.mock.calls[0][0].where.id.in as string[];
      expect(queried).not.toContain(TEACHER_ID);
    });

    it('returns [] without querying users when nobody else is qualified', async () => {
      storeLesson();
      tx.teachingRequirement.findMany.mockResolvedValue([
        { teacherId: TEACHER_ID, coTeacherId: null, studentGroupId: GROUP_ID },
      ]);

      await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([]);
      expect(tx.user.findMany).not.toHaveBeenCalled();
    });

    it('returns [] when no requirements exist for the subject', async () => {
      storeLesson();
      tx.teachingRequirement.findMany.mockResolvedValue([]);

      await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([]);
    });

    it('404s on an unknown lesson', async () => {
      tx.calendarLesson.findUnique.mockResolvedValue(null);

      await expect(service.suggestSubstitutes(LESSON_ID, testUser())).rejects.toThrow(
        NotFoundException,
      );
    });

    it('reads no behörigheter and no roster when the school has recorded none', async () => {
      storeLesson();
      tx.teachingRequirement.findMany.mockResolvedValue([
        { teacherId: OTHER_ID, coTeacherId: null, studentGroupId: OTHER_GROUP_ID },
      ]);
      tx.user.findMany.mockResolvedValue([{ id: OTHER_ID }]);
      tx.calendarLesson.findFirst.mockImplementation(answerFirst(null));

      await service.suggestSubstitutes(LESSON_ID, testUser());

      expect(tx.teacherSubjectQualification.findMany).not.toHaveBeenCalled();
      expect(tx.academicYear.findFirst).not.toHaveBeenCalled();
    });

    describe('with behörigheter recorded', () => {
      const LEGIT_ID = '13131313-1313-4313-8313-131313131313';
      const TILLATEN_ID = '14141414-1414-4414-8414-141414141414';
      const qualification = (overrides: Record<string, unknown> = {}) => ({
        userId: LEGIT_ID,
        subjectId: SUBJECT_ID,
        minGradeLevel: 7,
        maxGradeLevel: 9,
        kind: 'LEGITIMATION',
        validFrom: null,
        validTo: null,
        ...overrides,
      });

      beforeEach(() => {
        storeLesson();
        tx.teacherSubjectQualification.count.mockResolvedValue(3);
        // The lesson's class is a plain åk 7 class with no roster rows, so its
        // span is its own year, 7-7 — derived through the proxy's helper.
        tx.academicYear.findFirst.mockImplementation(({ where }: Query) =>
          Promise.resolve(
            (where?.studentGroups as { some?: { id?: string } } | undefined)?.some?.id === GROUP_ID
              ? { id: 'year-1', isActive: true, predecessorId: null }
              : null,
          ),
        );
        // The year's groups, which the span is derived over (attendanceSpan).
        tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: 7 }]);
        tx.studentGroupMember.findMany.mockResolvedValue([]);
        tx.teachingRequirement.findMany.mockResolvedValue([
          // Teaches this class, no behörighet recorded.
          { teacherId: PRIMARY_ID, coTeacherId: null, studentGroupId: GROUP_ID },
          // Teaches the subject elsewhere, no behörighet recorded.
          { teacherId: OTHER_ID, coTeacherId: null, studentGroupId: OTHER_GROUP_ID },
        ]);
        // The roster read asks about pupils; the candidate read asks by id.
        tx.user.findMany.mockImplementation((query: Query) =>
          Promise.resolve(
            query.where?.role === 'TEACHER'
              ? (query.where.id.in as string[]).map((id) => ({ id }))
              : [],
          ),
        );
        tx.calendarLesson.findFirst.mockImplementation(answerFirst(null));
      });

      it('puts a legitimerad teacher on no requirement ahead of the class’s own, and the tillåten one between', async () => {
        tx.teacherSubjectQualification.findMany.mockImplementation(
          answerRows([
            qualification(),
            qualification({ userId: TILLATEN_ID, kind: 'TILLATEN' }),
          ]),
        );

        await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
          { teacherId: LEGIT_ID, isPrimary: false, qualificationKind: 'LEGITIMATION' },
          { teacherId: TILLATEN_ID, isPrimary: false, qualificationKind: 'TILLATEN' },
          { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
          { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
        ]);
        expect(tx.teacherSubjectQualification.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { subjectId: { in: [SUBJECT_ID] } } }),
        );
      });

      it('badges the class’s own teacher when they hold a behörighet, and ranks them above an equal outsider', async () => {
        tx.teacherSubjectQualification.findMany.mockImplementation(
          answerRows([
            qualification({ userId: PRIMARY_ID, kind: 'BEHORIG' }),
            qualification({ userId: OTHER_ID, kind: 'BEHORIG' }),
          ]),
        );

        await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
          { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: 'BEHORIG' },
          { teacherId: OTHER_ID, isPrimary: false, qualificationKind: 'BEHORIG' },
        ]);
      });

      it('ignores a behörighet whose span misses the class, and one not valid on the lesson’s date', async () => {
        tx.teacherSubjectQualification.findMany.mockImplementation(
          answerRows([
            // Lågstadiet only: does not reach åk 7.
            qualification({ userId: LEGIT_ID, minGradeLevel: 1, maxGradeLevel: 6 }),
            // Expired before 2026-08-10.
            qualification({ userId: TILLATEN_ID, kind: 'TILLATEN', validTo: new Date('2026-06-30T00:00:00.000Z') }),
            // Subject teacher with a span that covers: badged.
            qualification({ userId: OTHER_ID, kind: 'BEHORIG' }),
          ]),
        );

        await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
          { teacherId: OTHER_ID, isPrimary: false, qualificationKind: 'BEHORIG' },
          { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
        ]);
      });

      describe('a subject that takes its behörighet from another (Behörighet som i ett annat ämne)', () => {
        const SOURCE_ID = '99999999-9999-4999-8999-999999999999';
        const usesSource = () =>
          tx.subject.findMany.mockImplementation((query: { where?: { qualificationSubjectId?: unknown } }) =>
            Promise.resolve(query.where?.qualificationSubjectId ? [{ id: SUBJECT_ID, qualificationSubjectId: SOURCE_ID }] : []),
          );

        it('lists and badges the teachers who hold the source subject, with the source row’s kind', async () => {
          usesSource();
          tx.teacherSubjectQualification.findMany.mockImplementation(
            answerRows([
              // Held in the source subject alone: derived for this lesson's subject.
              qualification({ userId: LEGIT_ID, subjectId: SOURCE_ID }),
              qualification({ userId: TILLATEN_ID, subjectId: SOURCE_ID, kind: 'TILLATEN' }),
            ]),
          );

          await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
            { teacherId: LEGIT_ID, isPrimary: false, qualificationKind: 'LEGITIMATION' },
            { teacherId: TILLATEN_ID, isPrimary: false, qualificationKind: 'TILLATEN' },
            { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
            { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
          ]);
          expect(tx.teacherSubjectQualification.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { subjectId: { in: [SUBJECT_ID, SOURCE_ID] } } }),
          );
        });

        it('keeps the source row’s årskurser and validity', async () => {
          usesSource();
          tx.teacherSubjectQualification.findMany.mockImplementation(
            answerRows([
              qualification({ userId: LEGIT_ID, subjectId: SOURCE_ID, minGradeLevel: 1, maxGradeLevel: 6 }),
              qualification({ userId: TILLATEN_ID, subjectId: SOURCE_ID, kind: 'TILLATEN', validTo: new Date('2026-06-30T00:00:00.000Z') }),
              qualification({ userId: OTHER_ID, subjectId: SOURCE_ID, kind: 'BEHORIG' }),
            ]),
          );

          await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
            { teacherId: OTHER_ID, isPrimary: false, qualificationKind: 'BEHORIG' },
            { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
          ]);
        });

        it('without the pointer, a row of another subject badges nobody, as it always did', async () => {
          tx.teacherSubjectQualification.findMany.mockImplementation(
            answerRows([qualification({ userId: LEGIT_ID, subjectId: SOURCE_ID })]),
          );

          await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
            { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
            { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
          ]);
        });
      });

      it('reads the span from the lesson’s whole attendance, as the vikarie warning does', async () => {
        // An extra åk 9 group on an åk 7 lesson: a 7–7 behörighet does not
        // cover it, a 7–9 one does. The picker's badge and the warning the
        // assignment answers with must read the same span.
        storeLesson({ extraGroups: [{ studentGroupId: OTHER_GROUP_ID }], participants: [] });
        tx.studentGroup.findMany.mockResolvedValue([
          { id: GROUP_ID, gradeLevel: 7 },
          { id: OTHER_GROUP_ID, gradeLevel: 9 },
        ]);
        tx.teacherSubjectQualification.findMany.mockImplementation(
          answerRows([
            qualification({ userId: LEGIT_ID, minGradeLevel: 7, maxGradeLevel: 7 }),
            qualification({ userId: TILLATEN_ID, kind: 'TILLATEN' }),
          ]),
        );

        await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
          { teacherId: TILLATEN_ID, isPrimary: false, qualificationKind: 'TILLATEN' },
          { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
          { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
        ]);
      });

      it('never suggests a teacher already on the lesson, however qualified', async () => {
        tx.teacherSubjectQualification.findMany.mockImplementation(
          answerRows([qualification({ userId: TEACHER_ID })]),
        );

        const answer = await service.suggestSubstitutes(LESSON_ID, testUser());

        expect(answer.map((s) => s.teacherId)).not.toContain(TEACHER_ID);
      });

      /*
       * A tioårig läsår (SFS 2025:729). The badge reads the lesson's span in
       * NIOARIG, as the behörigheter are stated and as the vikarie warning
       * judges it: a tioårig 10A is the 9 a "7–9" holds, its 11 the NIOARIG
       * 10 it does not, its 7 the NIOARIG 6 a "1–6" holds. A nioårig läsår
       * badges as it always did.
       */
      describe('in a tioårig läsår', () => {
        const yearNumbered = (gradeNumbering: 'NIOARIG' | 'TIOARIG', grade: number) => {
          // Projected by its select: a select without the numbering reads nioårig.
          tx.academicYear.findFirst.mockImplementation(
            answerFirst({ id: 'year-1', isActive: true, predecessorId: null, gradeNumbering }),
          );
          tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: grade }]);
        };

        it('badges a 7–9 behörighet on a tioårig 10A, as the vikarie warning judges it', async () => {
          yearNumbered('TIOARIG', 10);
          tx.teacherSubjectQualification.findMany.mockImplementation(answerRows([qualification()]));

          await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
            { teacherId: LEGIT_ID, isPrimary: false, qualificationKind: 'LEGITIMATION' },
            { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
            { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
          ]);
        });

        it('badges no 7–9 on a tioårig 11, and a 1–6 on a tioårig 7', async () => {
          tx.teacherSubjectQualification.findMany.mockImplementation(
            answerRows([
              qualification(),
              qualification({ userId: TILLATEN_ID, kind: 'TILLATEN', minGradeLevel: 1, maxGradeLevel: 6 }),
            ]),
          );

          yearNumbered('TIOARIG', 11);
          await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
            { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
            { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
          ]);

          yearNumbered('TIOARIG', 7);
          await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
            { teacherId: TILLATEN_ID, isPrimary: false, qualificationKind: 'TILLATEN' },
            { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
            { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
          ]);
        });

        it('a nioårig läsår badges as it always did: a 7–9 does not reach its 10, and does its 7', async () => {
          tx.teacherSubjectQualification.findMany.mockImplementation(answerRows([qualification()]));

          yearNumbered('NIOARIG', 10);
          await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
            { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
            { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
          ]);

          yearNumbered('NIOARIG', 7);
          await expect(service.suggestSubstitutes(LESSON_ID, testUser())).resolves.toEqual([
            { teacherId: LEGIT_ID, isPrimary: false, qualificationKind: 'LEGITIMATION' },
            { teacherId: PRIMARY_ID, isPrimary: true, qualificationKind: null },
            { teacherId: OTHER_ID, isPrimary: false, qualificationKind: null },
          ]);
        });
      });
    });
  });

  // Not covered deliberately: assignSubstitute/changeRoom on a CANCELLED
  // lesson are allowed by the code (only COMPLETED is blocked). That looks
  // intentional (prepare a lesson before reinstating it), so no test pins it
  // either way.
  it('rejects with BadRequestException, not a plain Error, on state violations', async () => {
    storeLesson({ status: 'COMPLETED' });

    await expect(service.cancel(LESSON_ID, {}, testUser())).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
