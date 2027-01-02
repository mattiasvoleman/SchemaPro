import { ConflictException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import type { NoticeInput } from '../notifications/notifications.service';
import { closeDays, closes, listExtraAndMoved, type ClosedDays, type TakenLesson } from './school-break-closing';

const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const YEAR_ID = '99999999-9999-4999-8999-999999999999';
const NOW = new Date('2027-02-10T09:00:00.000Z');

const date = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const at = (value: string, clock = '07:00'): Date => new Date(`${value}T${clock}:00.000Z`);

const lov = (from: string, to: string, span: [number, number] | null = null, yearId = YEAR_ID): ClosedDays => ({
  academicYearId: yearId,
  startDate: date(from),
  endDate: date(to),
  minGradeLevel: span?.[0] ?? null,
  maxGradeLevel: span?.[1] ?? null,
});

/** A lesson as the closing reads it. */
const lesson = (
  id: string,
  day: string,
  extra: { grade?: number | null; addedAt?: Date | null; movedFrom?: string | null; substitutes?: string[] } = {},
) => ({
  id,
  date: date(day),
  startsAt: at(day),
  addedAt: extra.addedAt ?? null,
  movedFromDate: extra.movedFrom ? date(extra.movedFrom) : null,
  subject: { name: 'Matematik' },
  studentGroup: { name: '8A', gradeLevel: extra.grade === undefined ? 8 : extra.grade },
  teachers: (extra.substitutes ?? []).map((teacherId) => ({ teacherId, role: 'SUBSTITUTE' })),
});

const meal = (id: string, day: string, grade: number | null = 8) => ({ id, date: date(day), studentGroup: { gradeLevel: grade } });

describe('closes', () => {
  it('holds both ends of the range and nothing outside it', () => {
    const week = lov('2027-02-22', '2027-02-26');
    expect(['2027-02-21', '2027-02-22', '2027-02-26', '2027-02-27'].map((day) => closes(week, date(day), 8))).toEqual([false, true, true, false]);
  });

  it('holds the årskurser of its span, and no group without one', () => {
    const nine = lov('2027-02-22', '2027-02-26', [7, 9]);
    expect([6, 7, 9, 10, null, undefined].map((grade) => closes(nine, date('2027-02-23'), grade))).toEqual([false, true, true, false, false, false]);
    expect(closes(lov('2027-02-22', '2027-02-26'), date('2027-02-23'), null)).toBe(true);
  });
});

describe('closeDays', () => {
  let tx: TxMock;
  let notices: NoticeInput[];
  let order: string[];
  const notifications = {
    notifyUsers: jest.fn(async (_tx: unknown, notice: NoticeInput) => {
      notices.push(notice);
      order.push(`notify ${notice.type}`);
      return notice.userIds.length;
    }),
  };

  const close = (rows: ClosedDays[], before: ClosedDays[] = []) =>
    closeDays(tx as unknown as PrismaClient, { schoolId: SCHOOL_ID, rows, before, notifications: notifications as never, now: NOW });

  /** The lessons there are: answered to the reading of what is taken, and to the reading of the lessons a notice names. */
  const givenLessons = (lessons: ReturnType<typeof lesson>[]): void => {
    tx.calendarLesson.findMany.mockImplementation(({ where }: { where: { id?: { in: string[] } } }) =>
      Promise.resolve(
        where.id
          ? lessons
              .filter((row) => where.id!.in.includes(row.id))
              .map((row) => ({ id: row.id, startsAt: row.startsAt, studentGroupId: 'g', roomId: null, subjectId: 's' }))
          : lessons,
      ),
    );
  };

  /** A delete that takes every row it is asked for, and says so in the order of things. */
  const takesAll = (model: string): void => {
    tx[model]!.deleteMany!.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) => {
      order.push(`delete ${model}`);
      return { count: where.id.in.length };
    });
  };
  const deleted = (model: string): string[] => tx[model]!.deleteMany!.mock.calls.flatMap(([arg]) => arg.where.id.in as string[]);

  beforeEach(() => {
    tx = createTxMock();
    notices = [];
    order = [];
    notifications.notifyUsers.mockClear();
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });
    for (const model of ['calendarLesson', 'calendarLunch', 'calendarRast', 'supervisionCover']) takesAll(model);
    tx.coverRequest.updateMany.mockImplementation(async () => {
      order.push('close request');
      return { count: 1 };
    });
  });

  it('reads nothing when the write names no row', async () => {
    await expect(close([])).resolves.toEqual([]);
    expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
    expect(tx.calendarLunch.findMany).not.toHaveBeenCalled();
  });

  it('takes what no lov had closed before, and nothing on a day that was closed already', async () => {
    givenLessons([lesson('closed-before', '2027-02-22'), lesson('newly', '2027-02-24')]);

    const taken = await close([lov('2027-02-22', '2027-02-26')], [lov('2027-02-22', '2027-02-23')]);

    expect(taken.map((row) => row.id)).toEqual(['newly']);
    expect(deleted('calendarLesson')).toEqual(['newly']);
  });

  it('takes nothing when the write only says again what was closed (a rename, a second lov over the week)', async () => {
    givenLessons([lesson('laid-after', '2027-02-23')]);

    await expect(close([lov('2027-02-22', '2027-02-26')], [lov('2027-02-22', '2027-02-26')])).resolves.toEqual([]);

    expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
  });

  it('takes the other årskurser when a lov widens to the whole school, and leaves the ones it had', async () => {
    givenLessons([lesson('åk8', '2027-02-23'), lesson('åk3', '2027-02-23', { grade: 3 }), lesson('språk', '2027-02-23', { grade: null })]);

    const taken = await close([lov('2027-02-22', '2027-02-26')], [lov('2027-02-22', '2027-02-26', [7, 9])]);

    expect(taken.map((row) => row.id)).toEqual(['åk3', 'språk']);
  });

  it('locks the lessons in id order before it deletes them, so a register being saved is waited for', async () => {
    givenLessons([lesson('b', '2027-02-23'), lesson('a', '2027-02-23')]);
    const raw: string[] = [];
    tx.$queryRaw.mockImplementation((async (strings: TemplateStringsArray) => {
      raw.push(strings.join('?'));
      order.push('lock');
      return [];
    }) as never);

    await close([lov('2027-02-22', '2027-02-26')]);

    expect(raw).toEqual(['SELECT "id" FROM "CalendarLessons" WHERE "id" = ANY(?::uuid[]) ORDER BY "id" FOR UPDATE']);
    expect(order.indexOf('lock')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('lock')).toBeLessThan(order.indexOf('delete calendarLesson'));
  });

  it('deletes with the protection it read by, so a register taken in between refuses the write', async () => {
    givenLessons([lesson('a', '2027-02-23')]);
    await close([lov('2027-02-22', '2027-02-26')]);
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['a'] }, status: 'SCHEDULED', startsAt: { gt: NOW }, attendanceRecords: { none: {} } },
    });
  });

  it.each(['calendarLesson', 'calendarLunch', 'calendarRast'])('refuses the whole write when %s takes fewer rows than were read', async (model) => {
    givenLessons([lesson('a', '2027-02-23')]);
    tx.calendarLunch.findMany.mockResolvedValue([meal('l', '2027-02-23')]);
    tx.calendarRast.findMany.mockResolvedValue([meal('r', '2027-02-23')]);
    // What a row rule that refuses a delete answers: no error, and no rows.
    tx[model]!.deleteMany!.mockResolvedValue({ count: 0 });

    const refused = await close([lov('2027-02-22', '2027-02-26')]).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(ConflictException);
    expect((refused as ConflictException).getResponse()).toMatchObject({ code: 'WRITE_CONFLICT' });
  });

  it('deletes a long calendar in pieces and counts them together', async () => {
    const many = Array.from({ length: 5001 }, (_, index) => lesson(`l${index}`, '2027-02-23'));
    givenLessons(many);
    await expect(close([lov('2027-02-22', '2027-02-26')])).resolves.toHaveLength(5001);
    expect(tx.calendarLesson.deleteMany.mock.calls.map(([arg]) => arg.where.id.in.length)).toEqual([5000, 1]);
  });

  it('tells a booked vikarie the pass is off, while the lesson can still be read', async () => {
    givenLessons([lesson('a', '2027-02-23', { substitutes: ['vik'] }), { ...lesson('b', '2027-02-24'), teachers: [{ teacherId: 'lead', role: 'LEAD' }] }]);

    await close([lov('2027-02-22', '2027-02-26')]);

    expect(notices).toEqual([expect.objectContaining({ type: 'LESSON_COVER_WITHDRAWN', userIds: ['vik'] })]);
    expect(order.indexOf('notify LESSON_COVER_WITHDRAWN')).toBeLessThan(order.indexOf('delete calendarLesson'));
    // Every teacher is read with the lesson, for the one notice of the save (school-break-notices.ts); the withdrawal is the vikarie's alone.
    const [asked] = tx.calendarLesson.findMany.mock.calls[0]!;
    expect(asked.select.teachers).toEqual({ select: { teacherId: true, role: true } });
  });

  it('tells a vikarie of a whole week in one notice', async () => {
    givenLessons([lesson('a', '2027-02-23', { substitutes: ['vik'] }), lesson('b', '2027-02-25', { substitutes: ['vik'] })]);

    await close([lov('2027-02-22', '2027-02-26')]);

    expect(notices).toEqual([expect.objectContaining({ type: 'LESSON_COVER_WITHDRAWN', userIds: ['vik'], meta: expect.objectContaining({ lessonCount: 2 }) })]);
  });

  it('removes lunch and rast only on the days newly closed for the class, and only those to come', async () => {
    tx.calendarLunch.findMany.mockResolvedValue([meal('new', '2027-02-24'), meal('old', '2027-02-22'), meal('other-grade', '2027-02-24', 3)]);
    tx.calendarRast.findMany.mockResolvedValue([meal('rast', '2027-02-24'), meal('rast-old', '2027-02-22')]);

    await close([lov('2027-02-22', '2027-02-26', [7, 9])], [lov('2027-02-22', '2027-02-23', [7, 9])]);

    expect(deleted('calendarLunch')).toEqual(['new']);
    expect(deleted('calendarRast')).toEqual(['rast']);
    expect(tx.calendarLunch.findMany.mock.calls[0]![0].where).toEqual({
      schoolId: SCHOOL_ID,
      startsAt: { gt: NOW },
      OR: [{ date: { gte: date('2027-02-22'), lte: date('2027-02-26') } }],
    });
  });

  describe('the rastvaktspass on a closed day', () => {
    const cover = (id: string, areaId: string, day: string, decision: 'SUBSTITUTE' | 'NO_COVER' = 'SUBSTITUTE') => ({
      id,
      shiftId: `shift-${id}`,
      date: date(day),
      areaId,
      startsAt: at(day, '09:00'),
      endsAt: at(day, '09:20'),
      decision,
      substituteId: decision === 'SUBSTITUTE' ? `vik-${id}` : null,
      shift: { academicYearId: YEAR_ID },
    });
    const givenAreas = () => {
      tx.supervisionArea.findMany.mockResolvedValue([
        { id: 'upper', name: 'Skolgården', siteId: null, minGradeLevel: 7, maxGradeLevel: 9 },
        { id: 'lower', name: 'Lekplatsen', siteId: null, minGradeLevel: 1, maxGradeLevel: 3 },
        { id: 'all', name: 'Entrén', siteId: null, minGradeLevel: 1, maxGradeLevel: 9 },
      ]);
      tx.academicYear.findMany.mockResolvedValue([
        { id: YEAR_ID, startDate: date('2026-08-17'), endDate: date('2027-06-11'), gradeNumbering: 'NIOARIG' },
      ]);
    };
    /** The school's lov as the database holds them once the write is done. */
    const givenStored = (...rows: ClosedDays[]) => tx.schoolBreak.findMany.mockResolvedValue(rows);

    it('deletes the decisions of the areas the lov newly closes, and tells the booked vikarie', async () => {
      givenAreas();
      const prao = lov('2027-02-22', '2027-02-26', [7, 9]);
      givenStored(prao);
      tx.supervisionCover.findMany.mockResolvedValue([
        cover('a', 'upper', '2027-02-23'),
        cover('b', 'upper', '2027-02-24', 'NO_COVER'),
        // The yard of åk 1–3, and the one of the whole school, are still in use.
        cover('c', 'lower', '2027-02-23'),
        cover('d', 'all', '2027-02-23'),
      ]);

      await close([prao]);

      expect(deleted('supervisionCover')).toEqual(['a', 'b']);
      expect(notices).toEqual([expect.objectContaining({ type: 'SUPERVISION_COVER_WITHDRAWN', userIds: ['vik-a'] })]);
      expect(tx.supervisionCover.findMany.mock.calls[0]![0].where).toMatchObject({ schoolId: SCHOOL_ID, startsAt: { gt: NOW } });
    });

    it('counts only the lov of the pass’s own läsår as closed before', async () => {
      givenAreas();
      const mine = lov('2027-02-22', '2027-02-26');
      givenStored(mine);
      tx.supervisionCover.findMany.mockResolvedValue([cover('a', 'upper', '2027-02-23')]);

      await close([mine], [lov('2027-02-22', '2027-02-26', null, 'another-year')]);

      expect(deleted('supervisionCover')).toEqual(['a']);
    });

    it('reads an earlier lov of a tioårig läsår in that numbering: its 8–10 is nioårig 7–9', async () => {
      givenAreas();
      tx.academicYear.findMany.mockResolvedValue([{ id: YEAR_ID, startDate: date('2026-08-17'), endDate: date('2027-06-11'), gradeNumbering: 'TIOARIG' }]);
      const earlier = lov('2027-02-22', '2027-02-26', [8, 10]);
      const wider = lov('2027-02-22', '2027-02-26');
      givenStored(earlier, wider);
      tx.supervisionCover.findMany.mockResolvedValue([cover('upper', 'upper', '2027-02-23'), cover('lower', 'lower', '2027-02-23')]);

      await close([wider], [earlier]);

      expect(deleted('supervisionCover')).toEqual(['lower']);
    });

    it('leaves a pass on a day its area was closed already', async () => {
      givenAreas();
      const earlier = lov('2027-02-22', '2027-02-23');
      const wider = lov('2027-02-22', '2027-02-26');
      givenStored(earlier, wider);
      tx.supervisionCover.findMany.mockResolvedValue([cover('old', 'upper', '2027-02-23'), cover('new', 'upper', '2027-02-24')]);

      await close([wider], [earlier]);

      expect(deleted('supervisionCover')).toEqual(['new']);
    });
  });

  describe('a question to colleagues', () => {
    const givenQuestion = (lines: Array<{ requestId: string; calendarLessonId: string }>) => {
      tx.coverRequestLesson.findMany.mockImplementation(({ where }: { where: { calendarLessonId?: { in: string[] }; requestId?: { in: string[] } } }) =>
        Promise.resolve(
          lines.filter((line) =>
            where.calendarLessonId ? where.calendarLessonId.in.includes(line.calendarLessonId) : where.requestId!.in.includes(line.requestId),
          ),
        ),
      );
      tx.coverRequestRecipient.findMany.mockResolvedValue([{ userId: 'colleague' }]);
    };

    it('is closed when no lesson of it is left, and those who have not answered are told it is not needed', async () => {
      givenLessons([lesson('a', '2027-02-23'), lesson('b', '2027-02-24')]);
      givenQuestion([
        { requestId: 'q', calendarLessonId: 'a' },
        { requestId: 'q', calendarLessonId: 'b' },
      ]);

      await close([lov('2027-02-22', '2027-02-26')]);

      expect(tx.coverRequest.updateMany).toHaveBeenCalledWith({ where: { id: 'q', status: 'OPEN' }, data: { status: 'CLOSED' } });
      expect(tx.coverRequestRecipient.findMany).toHaveBeenCalledWith({ where: { requestId: 'q', answer: 'PENDING' }, select: { userId: true } });
      expect(notices).toEqual([
        expect.objectContaining({ type: 'COVER_REQUEST_CLOSED', userIds: ['colleague'], meta: expect.objectContaining({ reason: 'NOT_NEEDED', lessonCount: 2 }) }),
      ]);
      expect(order.indexOf('close request')).toBeLessThan(order.indexOf('delete calendarLesson'));
    });

    it('stands while a lesson of it is left', async () => {
      givenLessons([lesson('a', '2027-02-23')]);
      givenQuestion([
        { requestId: 'q', calendarLessonId: 'a' },
        { requestId: 'q', calendarLessonId: 'elsewhere' },
      ]);

      await close([lov('2027-02-22', '2027-02-26')]);

      expect(tx.coverRequest.updateMany).not.toHaveBeenCalled();
      expect(notices).toEqual([]);
    });

    it('is not told of by a write that did not end it', async () => {
      givenLessons([lesson('a', '2027-02-23')]);
      givenQuestion([{ requestId: 'q', calendarLessonId: 'a' }]);
      // The job ended it in between; the job tells.
      tx.coverRequest.updateMany.mockResolvedValue({ count: 0 });

      await close([lov('2027-02-22', '2027-02-26')]);

      expect(notices).toEqual([]);
    });
  });
});

describe('listExtraAndMoved', () => {
  const taken = (rows: ReturnType<typeof lesson>[]) => rows as unknown as TakenLesson[];

  it('names the lessons added by hand or moved there from another day, on the school’s clock and in the order they would have been held', async () => {
    const tx = createTxMock();
    tx.school.findUnique.mockResolvedValue({ timezone: 'Europe/Stockholm' });

    const list = await listExtraAndMoved(
      tx as unknown as PrismaClient,
      SCHOOL_ID,
      taken([
        lesson('plain', '2027-02-22'),
        lesson('moved', '2027-02-24', { movedFrom: '2027-03-01' }),
        lesson('extra', '2027-02-23', { addedAt: at('2027-01-05') }),
        // Moved to another time on its own day: the week had it there anyway.
        lesson('same-day', '2027-02-25', { movedFrom: '2027-02-25' }),
      ]),
    );

    // 07:00Z is 08:00 in Stockholm in February.
    expect(list).toEqual([
      { date: '2027-02-23', startTime: '08:00', subjectName: 'Matematik', groupName: '8A', kind: 'EXTRA' },
      { date: '2027-02-24', startTime: '08:00', subjectName: 'Matematik', groupName: '8A', kind: 'MOVED' },
    ]);
  });

  it('reads nothing when there is nothing to name', async () => {
    const tx = createTxMock();
    await expect(listExtraAndMoved(tx as unknown as PrismaClient, SCHOOL_ID, taken([lesson('plain', '2027-02-22')]))).resolves.toEqual([]);
    expect(tx.school.findUnique).not.toHaveBeenCalled();
  });
});
