import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  createPrismaMock,
  createTxMock,
  testUser,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import { recordedReads } from '../../test/utils/recorded-reads';
import { Role } from '../auth/enums/role.enum';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import { ATTENDANCE_REGISTER_BUSY, AttendanceService } from './attendance.service';
import type { ReportAttendanceDto } from './dto/report-attendance.dto';

const NOW = new Date('2026-09-02T06:05:00.000Z');
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const LESSON_ID = '44444444-4444-4444-8444-444444444444';
const PRIMARY_GROUP = '11111111-1111-4111-8111-aaaaaaaaaaaa';
const EXTRA_GROUP = '11111111-1111-4111-8111-bbbbbbbbbbbb';
const TEACHER_ID = '22222222-2222-4222-8222-222222222222';
const STUDENT_A = '55555555-5555-4555-8555-555555555555';
const STUDENT_B = '66666666-6666-4666-8666-666666666666';
const GUARDIAN_ID = '77777777-7777-4777-8777-777777777777';

/**
 * A Wednesday 09:00–09:45 lesson at a Europe/Stockholm school, materialized the
 * way CalendarService.publish materializes it: `startsAt`/`endsAt` are the UTC
 * instants for that wall clock (CEST, +02:00 in September), not the clock parts.
 */
const lessonRow = (overrides: Record<string, unknown> = {}) => ({
  id: LESSON_ID,
  schoolId: SCHOOL_ID,
  studentGroupId: PRIMARY_GROUP,
  date: new Date('2026-09-02T00:00:00.000Z'),
  startsAt: new Date('2026-09-02T07:00:00.000Z'),
  endsAt: new Date('2026-09-02T07:45:00.000Z'),
  subject: { name: 'Matematik' },
  school: { timezone: 'Europe/Stockholm' },
  extraGroups: [] as Array<{ studentGroupId: string }>,
  ...overrides,
});

/** A `@db.Time` value as Prisma returns it: wall clock on the UTC epoch day. */
const wallClock = (hhmm: string): Date => new Date(`1970-01-01T${hhmm}:00.000Z`);

const STUDENT_C = '99999999-9999-4999-8999-999999999999';

/*
 * The database as Prisma answers it.
 *
 * A stub that resolves a whole row hands the service every column whether its
 * query asked for it or not, so a `select` that forgot a column the service
 * goes on to read passes here and fails in production as `undefined`. These
 * answer the way Prisma 5 does: only the selected columns come back, a select
 * with nothing truthy in it is refused before anything is read, a relation
 * named as `{}` comes back whole, and a findUnique without its key is refused.
 * A `where` is applied to the columns a fixture row spells out; a column the
 * row leaves out does not constrain it, so fixtures name only what a test is
 * about.
 */
type Row = Record<string, any>;
type Query = { where?: Row; select?: Row };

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

const same = (a: unknown, b: unknown): boolean =>
  a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([column, condition]) => {
    const value = row[column];
    if (value === undefined) return true;
    if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
      return Object.entries(condition as Row).every(([operator, operand]) =>
        operator === 'in'
          ? (operand as unknown[]).some((candidate) => same(value, candidate))
          : matches(value, { [operator]: operand }),
      );
    }
    return same(value, condition);
  });
}

/** findMany over a table: the rows the `where` admits, as selected. */
const answerRows =
  (rows: Row[]) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    return Promise.resolve(
      rows.filter((row) => matches(row, query.where)).map((row) => project(row, query.select)),
    );
  };

/** findUnique over a table; a compound key names columns of the row itself. */
const answerUnique =
  (rows: Row[]) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    const key = Object.fromEntries(
      Object.entries(query.where ?? {}).flatMap(([column, value]) =>
        column.includes('_') && value !== null && typeof value === 'object'
          ? Object.entries(value as Row)
          : [[column, value]],
      ),
    );
    if (Object.keys(key).length === 0) {
      throw new Error('Prisma refuses a findUnique without its unique key.');
    }
    const row = rows.find((candidate) => matches(candidate, key));
    return Promise.resolve(row ? project(row, query.select) : null);
  };

const dto = (
  records: ReportAttendanceDto['records'],
): ReportAttendanceDto => ({ calendarLessonId: LESSON_ID, records });

describe('AttendanceService', () => {
  let service: AttendanceService;
  let tx: TxMock;
  let prisma: PrismaMock;
  let notifications: { guardiansToTellOfAbsence: jest.Mock; notifyUsers: jest.Mock };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    notifications = {
      // The database's answer: every pupil asked about has the one guardian.
      guardiansToTellOfAbsence: jest.fn((_tx: unknown, pupils: string[]) => Promise.resolve(new Map(pupils.map((id) => [id, [GUARDIAN_ID]])))),
      notifyUsers: jest.fn().mockResolvedValue(1),
    };
    service = new AttendanceService(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
    );

    storeLesson();
    tx.calendarLessonTeacher.findUnique.mockImplementation(
      answerUnique([{ id: 'assignment', calendarLessonId: LESSON_ID, teacherId: TEACHER_ID }]),
    );
    // A mark is written: a conditional update over an older one, or an insert.
    tx.attendanceRecord.updateMany.mockResolvedValue({ count: 1 });
    tx.attendanceRecord.createMany.mockResolvedValue({ count: 1 });
    // Nothing in the register yet — the ordinary first report.
    register([]);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const teacher = () => testUser({ role: Role.TEACHER, userId: TEACHER_ID });

  /** The lesson as the database holds it, read by id under RLS. */
  const storeLesson = (overrides: Record<string, unknown> = {}) =>
    tx.calendarLesson.findUnique.mockImplementation(answerUnique([lessonRow(overrides)]));

  type Write = { how: 'update' | 'insert'; studentId: string; args: Record<string, any> };
  /** The register's writes in the order they were made: which pupil, and how. */
  const writes = (): Write[] =>
    [
      ...tx.attendanceRecord.updateMany.mock.calls.map((call, i) => ({
        how: 'update' as const,
        order: tx.attendanceRecord.updateMany.mock.invocationCallOrder[i]!,
        args: call[0] as Record<string, any>,
      })),
      ...tx.attendanceRecord.createMany.mock.calls.map((call, i) => ({
        how: 'insert' as const,
        order: tx.attendanceRecord.createMany.mock.invocationCallOrder[i]!,
        args: call[0] as Record<string, any>,
      })),
    ]
      .sort((a, b) => a.order - b.order)
      .map(({ how, args }) => ({ how, args, studentId: how === 'update' ? args['where'].studentId : args['data'][0].studentId }));
  const expectNothingWritten = () => {
    expect(tx.attendanceRecord.updateMany).not.toHaveBeenCalled();
    expect(tx.attendanceRecord.createMany).not.toHaveBeenCalled();
  };
  /** The values the first insert wrote. */
  const inserted = () => (tx.attendanceRecord.createMany.mock.calls[0]?.[0] as { data: Array<Record<string, unknown>> }).data[0]!;

  /** The attendance register as it stood before the batch arrived. */
  const register = (
    rows: Array<{ calendarLessonId: string; studentId: string; status: string }>,
  ) => tx.attendanceRecord.findMany.mockImplementation(answerRows(rows));

  /**
   * `tx.user.findMany` serves two different reads — the home-class half of the
   * roster and the names of students whose guardians get alerted. Only the
   * first constrains `studentGroupId`, which is what tells them apart.
   */
  const arrangeUsers = (options: {
    homeClass?: string[];
    named?: Array<{ id: string; firstName: string; lastName: string }>;
  }) => {
    tx.user.findMany.mockImplementation((query: Query) =>
      query.where?.studentGroupId
        ? answerRows((options.homeClass ?? []).map((id) => ({ id, studentGroupId: PRIMARY_GROUP })))(query)
        : answerRows(options.named ?? [])(query),
    );
  };

  /** The common case: everybody in the batch is a member of the home class. */
  const arrangeRoster = (studentIds: string[]) =>
    arrangeUsers({ homeClass: studentIds });

  /**
   * The day's absences were asked of app.reported_absences, once, and never of
   * the table: a teacher reads no AbsenceReports row, and with it no note.
   */
  const expectDayAskedOfTheFunction = (day: string) => {
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const [query] = tx.$queryRaw.mock.calls[0] as [Prisma.Sql];
    expect(query.sql).toBe(
      'SELECT "studentId", "startTime", "endTime" FROM app.reported_absences(?::date)',
    );
    expect(query.values).toEqual([day]);
    expect(tx.absenceReport.findMany).not.toHaveBeenCalled();
  };

  // -------------------------------------------------------------------------
  // Writing records
  // -------------------------------------------------------------------------

  describe('writing records', () => {
    it('writes the records in pupil order, whatever the batch order and whatever is there already', async () => {
      arrangeRoster([STUDENT_A, STUDENT_B, STUDENT_C]);
      // C has a record already, A and B none yet.
      register([{ calendarLessonId: LESSON_ID, studentId: STUDENT_C, status: 'PRESENT' }]);

      await service.reportAttendance(
        dto([
          { studentId: STUDENT_C, status: 'LATE' as never },
          { studentId: STUDENT_B, status: 'LATE' as never },
          { studentId: STUDENT_A, status: 'LATE' as never },
        ]),
        teacher(),
      );

      // The same order for every save of the lesson, whatever each read: two
      // saves never hold one each of the other's rows or versions. No wait
      // for an apply and no refusal of the save (20261114090000).
      expect(writes().map((write) => [write.studentId, write.how])).toEqual([
        [STUDENT_A, 'insert'],
        [STUDENT_B, 'insert'],
        [STUDENT_C, 'update'],
      ]);
    });

    it('waits for a lock at most 5 s, set before anything is read', async () => {
      arrangeRoster([STUDENT_A]);

      await service.reportAttendance(dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]), teacher());

      // The lock_timeout first, then the lesson's row FOR SHARE (Elevens lektion för dagen: a move and a save
      // meet in one order), the second after the lesson is read and before anything else is asked of it.
      expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
      const [strings] = tx.$executeRaw.mock.calls[0] as [TemplateStringsArray];
      expect(strings.join('?')).toBe("SELECT set_config('lock_timeout', '5s', true)");
      expect(tx.$executeRaw.mock.invocationCallOrder[0]!).toBeLessThan(tx.calendarLesson.findUnique.mock.invocationCallOrder[0]!);
    });

    describe('Elevens lektion för dagen: a pupil moved off the lesson', () => {
      it('takes the lesson’s row FOR SHARE before it reads who was moved, so a move and a save meet in one order', async () => {
        arrangeRoster([STUDENT_A]);

        await service.reportAttendance(dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]), teacher());

        const [lock] = tx.$executeRaw.mock.calls[1] as [Prisma.Sql];
        expect(lock.sql).toBe('SELECT app.lesson_pupil_register_lock(?::uuid)');
        expect(lock.values).toEqual([LESSON_ID]);
        expect(tx.$executeRaw.mock.invocationCallOrder[1]!).toBeGreaterThan(tx.calendarLesson.findUnique.mock.invocationCallOrder[0]!);
        expect(tx.$executeRaw.mock.invocationCallOrder[1]!).toBeLessThan(tx.lessonPupilMove.findMany.mock.invocationCallOrder[0]!);
        expect(tx.$executeRaw.mock.invocationCallOrder[1]!).toBeLessThan(tx.attendanceRecord.createMany.mock.invocationCallOrder[0]!);
      });

      it('drops the entry of a pupil moved off, counts it, and writes the rest: a queued register still drains', async () => {
        arrangeRoster([STUDENT_A, STUDENT_B]);
        tx.lessonPupilMove.findMany.mockResolvedValue([{ fromLessonId: LESSON_ID, studentId: STUDENT_B }]);

        const result = await service.reportAttendance(
          dto([
            { studentId: STUDENT_A, status: 'PRESENT' as never },
            { studentId: STUDENT_B, status: 'ABSENT' as never },
          ]),
          teacher(),
        );

        expect(result).toEqual({ created: 1, updated: 0, movedAway: 1 });
        expect(writes().map((write) => write.studentId)).toEqual([STUDENT_A]);
        // The move was asked of this lesson's pupils among the entries, nothing wider.
        expect(tx.lessonPupilMove.findMany).toHaveBeenCalledWith({
          where: { fromLessonId: { in: [LESSON_ID] }, studentId: { in: [STUDENT_A, STUDENT_B] } },
          select: { fromLessonId: true, studentId: true },
        });
      });

      it('writes nothing, and alerts nobody, for a register whose only entries are moved off', async () => {
        arrangeRoster([STUDENT_B]);
        tx.lessonPupilMove.findMany.mockResolvedValue([{ fromLessonId: LESSON_ID, studentId: STUDENT_B }]);

        const result = await service.reportAttendance(dto([{ studentId: STUDENT_B, status: 'ABSENT' as never }]), teacher());

        expect(result).toEqual({ created: 0, updated: 0, movedAway: 1 });
        expectNothingWritten();
        expect(notifications.notifyUsers).not.toHaveBeenCalled();
      });

      it('answers as it always did when nobody is moved: no movedAway', async () => {
        arrangeRoster([STUDENT_A]);
        const result = await service.reportAttendance(dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]), teacher());
        expect(result).toEqual({ created: 1, updated: 0 });
      });
    });

    it('answers 409 ATTENDANCE_REGISTER_BUSY when a lock is waited for 5 s, and nothing else as that', async () => {
      arrangeRoster([STUDENT_A]);
      // The database's lock_timeout, as the driver reports it: an SS12000 apply
      // that changes the e-mail of a person this save names holds that row.
      tx.attendanceRecord.createMany.mockRejectedValueOnce(new Error('canceling statement due to lock timeout (55P03)'));
      await expect(
        service.reportAttendance(dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]), teacher()),
      ).rejects.toMatchObject({ status: 409, response: { code: ATTENDANCE_REGISTER_BUSY } });

      tx.attendanceRecord.createMany.mockRejectedValueOnce(new Error('something else'));
      await expect(
        service.reportAttendance(dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]), teacher()),
      ).rejects.toThrow('something else');
    });

    it('writes one row per entry and separates creates from updates', async () => {
      arrangeRoster([STUDENT_A, STUDENT_B]);
      // B is in the register already, A is not.
      register([{ calendarLessonId: LESSON_ID, studentId: STUDENT_B, status: 'PRESENT' }]);
      const user = teacher();

      await expect(
        service.reportAttendance(
          dto([
            { studentId: STUDENT_A, status: 'PRESENT' as never },
            { studentId: STUDENT_B, status: 'LATE' as never, note: 'Buss sen' },
          ]),
          user,
        ),
      ).resolves.toEqual({ created: 1, updated: 1 });

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.attendanceRecord.createMany).toHaveBeenCalledWith({
        data: [
          {
            schoolId: SCHOOL_ID,
            calendarLessonId: LESSON_ID,
            studentId: STUDENT_A,
            status: 'PRESENT',
            recordedById: TEACHER_ID,
            recordedAt: NOW,
            note: null,
          },
        ],
        skipDuplicates: true,
      });
      // Only over an older mark (or one from before marks were dated).
      expect(tx.attendanceRecord.updateMany).toHaveBeenCalledWith({
        where: {
          calendarLessonId: LESSON_ID,
          studentId: STUDENT_B,
          OR: [{ recordedAt: null }, { recordedAt: { lte: NOW } }],
        },
        data: { status: 'LATE', recordedById: TEACHER_ID, recordedAt: NOW, note: 'Buss sen' },
      });
    });

    it('keeps a newer mark: a late one is neither written over it nor alerted', async () => {
      // A phone mark that arrives days late, after a correction on the web:
      // the register holds a later recordedAt, so both conditional updates
      // match nothing and the insert meets the row.
      arrangeUsers({ homeClass: [STUDENT_A], named: [{ id: STUDENT_A, firstName: 'Åsa', lastName: 'Åkesson' }] });
      register([{ calendarLessonId: LESSON_ID, studentId: STUDENT_A, status: 'EXCUSED' }]);
      tx.attendanceRecord.updateMany.mockResolvedValue({ count: 0 });
      tx.attendanceRecord.createMany.mockResolvedValue({ count: 0 });

      await expect(
        service.reportAttendance(
          {
            calendarLessonId: LESSON_ID,
            records: [{ studentId: STUDENT_A, status: 'ABSENT' as never, recordedAt: '2026-09-01T09:10:00.000Z' }],
          } as never,
          teacher(),
        ),
      ).resolves.toEqual({ created: 0, updated: 0 });

      expect(writes().map((write) => write.how)).toEqual(['update', 'insert', 'update']);
      expect(writes()[0]!.args['where'].OR).toEqual([{ recordedAt: null }, { recordedAt: { lte: new Date('2026-09-01T09:10:00.000Z') } }]);
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it('writes over a row a concurrent save has just inserted, when this mark is not older', async () => {
      arrangeRoster([STUDENT_A]);
      // Nothing at the read; the insert meets the other save's row, and the
      // conditional update then goes through.
      tx.attendanceRecord.createMany.mockResolvedValue({ count: 0 });

      await expect(
        service.reportAttendance(dto([{ studentId: STUDENT_A, status: 'LATE' as never }]), teacher()),
      ).resolves.toEqual({ created: 0, updated: 1 });
      expect(writes().map((write) => write.how)).toEqual(['insert', 'update']);
    });

    it('lets the later of two marks of one pupil in a batch stand, and alerts by what stands', async () => {
      // The phone's queue keeps every submit: the same pupil can come twice,
      // the later mark last or first.
      arrangeUsers({ homeClass: [STUDENT_A], named: [{ id: STUDENT_A, firstName: 'Åsa', lastName: 'Åkesson' }] });
      register([{ calendarLessonId: LESSON_ID, studentId: STUDENT_A, status: 'PRESENT' }]);
      // The later mark (PRESENT, 09:20) is written; the earlier ABSENT (09:10) then meets it.
      tx.attendanceRecord.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValue({ count: 0 });
      tx.attendanceRecord.createMany.mockResolvedValue({ count: 0 });

      await expect(
        service.reportAttendance(
          {
            calendarLessonId: LESSON_ID,
            records: [
              { studentId: STUDENT_A, status: 'PRESENT' as never, recordedAt: '2026-09-01T09:20:00.000Z' },
              { studentId: STUDENT_A, status: 'ABSENT' as never, recordedAt: '2026-09-01T09:10:00.000Z' },
            ],
          } as never,
          teacher(),
        ),
      ).resolves.toEqual({ created: 0, updated: 1 });
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('stores a missing note and a principal without a userId as null', async () => {
      arrangeRoster([STUDENT_A]);

      await service.reportAttendance(
        dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]),
        testUser({ role: Role.SCHOOL_ADMIN, userId: undefined }),
      );

      expect(inserted()).toEqual(expect.objectContaining({ note: null, recordedById: null }));
    });

    it('throws NotFound when RLS hides the lesson', async () => {
      tx.calendarLesson.findUnique.mockResolvedValue(null);

      await expect(
        service.reportAttendance(
          dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]),
          teacher(),
        ),
      ).rejects.toThrow(new NotFoundException(`Calendar lesson not found: ${LESSON_ID}`));
      expectNothingWritten();
    });

    it('rejects a teacher who is not assigned to the lesson', async () => {
      arrangeRoster([STUDENT_A]);
      tx.calendarLessonTeacher.findUnique.mockResolvedValue(null);

      await expect(
        service.reportAttendance(
          dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]),
          teacher(),
        ),
      ).rejects.toThrow('You are not assigned to this lesson');
      expectNothingWritten();
    });

    it('rejects a teacher principal that carries no userId', async () => {
      arrangeRoster([STUDENT_A]);

      await expect(
        service.reportAttendance(
          dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]),
          testUser({ role: Role.TEACHER, userId: undefined }),
        ),
      ).rejects.toThrow('Teacher userId is missing');
      expect(tx.calendarLessonTeacher.findUnique).not.toHaveBeenCalled();
    });

    it('does not look for a teacher assignment when an admin reports', async () => {
      arrangeRoster([STUDENT_A]);

      await service.reportAttendance(
        dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]),
        testUser({ role: Role.SCHOOL_ADMIN }),
      );

      expect(tx.calendarLessonTeacher.findUnique).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Roster — finding 3
  // -------------------------------------------------------------------------

  describe('roster', () => {
    it('resolves membership from the lesson group, its extra groups and the participant list', async () => {
      storeLesson({ extraGroups: [{ studentGroupId: EXTRA_GROUP }] });
      arrangeRoster([STUDENT_A]);

      // The same student twice: the roster lookup is asked once, not twice.
      await service.reportAttendance(
        dto([
          { studentId: STUDENT_A, status: 'PRESENT' as never },
          { studentId: STUDENT_A, status: 'PRESENT' as never },
        ]),
        teacher(),
      );

      // Membership as recorded: no role or isActive filter (see the service).
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: {
          studentGroupId: { in: [PRIMARY_GROUP, EXTRA_GROUP] },
          id: { in: [STUDENT_A] },
        },
        select: { id: true, studentGroupId: true },
      });
      expect(tx.studentGroupMember.findMany).toHaveBeenCalledWith({
        where: {
          studentGroupId: { in: [PRIMARY_GROUP, EXTRA_GROUP] },
          studentId: { in: [STUDENT_A] },
        },
        select: { studentId: true, studentGroupId: true },
      });
      expect(tx.calendarLessonStudent.findMany).toHaveBeenCalledWith({
        where: { calendarLessonId: { in: [LESSON_ID] }, studentId: { in: [STUDENT_A] } },
        select: { calendarLessonId: true, studentId: true },
      });
    });

    it('accepts a student whose home class is the lesson group', async () => {
      arrangeUsers({ homeClass: [STUDENT_A] });

      await expect(
        service.reportAttendance(
          dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]),
          teacher(),
        ),
      ).resolves.toEqual({ created: 1, updated: 0 });
    });

    it('accepts a student who only holds a teaching-group membership', async () => {
      // A nivågrupp has no home-class members at all — StudentGroupMembers is
      // the only place its roster exists.
      arrangeUsers({ homeClass: [] });
      tx.studentGroupMember.findMany.mockResolvedValue([
        { studentId: STUDENT_A, studentGroupId: PRIMARY_GROUP },
      ]);

      await expect(
        service.reportAttendance(
          dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]),
          teacher(),
        ),
      ).resolves.toEqual({ created: 1, updated: 0 });
    });

    it('accepts a student named individually on the lesson', async () => {
      arrangeUsers({ homeClass: [] });
      tx.calendarLessonStudent.findMany.mockResolvedValue([
        { studentId: STUDENT_A, calendarLessonId: LESSON_ID },
      ]);

      await expect(
        service.reportAttendance(
          dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]),
          teacher(),
        ),
      ).resolves.toEqual({ created: 1, updated: 0 });
    });

    it('accepts a mark on class svenska for a pupil a replacing group takes off it: a queued batch drains, an old mark is corrected', async () => {
      // Ersättande grupper: SvA7 replaces the lesson's subject and holds
      // Student A, so the register's list (ACTIVE) leaves A out. What a
      // register may NAME (RECORDED) is a superset of it: a membership has no
      // dates, so marking SvA7 as replacing would otherwise refuse a batch
      // queued before it, and every correction to a mark A already has.
      const SVA7 = '11111111-1111-4111-8111-cccccccccccc';
      const SVENSKA = '99999999-9999-4999-8999-999999999999';
      storeLesson({ subjectId: SVENSKA });
      arrangeUsers({ homeClass: [STUDENT_A, STUDENT_B] });
      tx.studentGroup.findMany.mockResolvedValue([
        { id: SVA7, replacesSubjectId: SVENSKA, academicYearId: 'y', kind: 'TEACHING_GROUP', halfOfId: null },
        { id: PRIMARY_GROUP, replacesSubjectId: null, academicYearId: 'y', kind: 'CLASS', halfOfId: null },
      ]);
      tx.studentGroupMember.findMany.mockImplementation((query: Query) =>
        answerRows([{ studentId: STUDENT_A, studentGroupId: SVA7 }])(query),
      );

      await expect(
        service.reportAttendance(
          dto([
            { studentId: STUDENT_A, status: 'PRESENT' as never },
            { studentId: STUDENT_B, status: 'ABSENT' as never },
          ]),
          teacher(),
        ),
      ).resolves.toEqual({ created: 2, updated: 0 });
      // The check never asks which groups replace a subject.
      expect(tx.studentGroup.findMany).not.toHaveBeenCalled();
    });

    it('rejects a student on none of the membership sources, naming the id', async () => {
      arrangeUsers({ homeClass: [] });

      const promise = service.reportAttendance(
        dto([{ studentId: STUDENT_B, status: 'ABSENT' as never }]),
        teacher(),
      );

      await expect(promise).rejects.toThrow(ForbiddenException);
      await expect(promise).rejects.toThrow(
        `These students are not on the roster for lesson ${LESSON_ID}: ${STUDENT_B}`,
      );
      expectNothingWritten();
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('names every student off the roster, and says how to put it right', async () => {
      // The ids are what the mobile client sent and what the membership has to
      // be corrected against; the rest is the correction.
      arrangeUsers({ homeClass: [STUDENT_A] });

      await expect(
        service.reportAttendance(
          dto([
            { studentId: STUDENT_A, status: 'PRESENT' as never },
            { studentId: STUDENT_B, status: 'PRESENT' as never },
            { studentId: STUDENT_C, status: 'PRESENT' as never },
          ]),
          teacher(),
        ),
      ).rejects.toThrow(
        new ForbiddenException(
          `These students are not on the roster for lesson ${LESSON_ID}: ` +
            `${STUDENT_B}, ${STUDENT_C}. Attendance can only be recorded for ` +
            'students in the lesson group, in a group joined to the lesson, or ' +
            'named as individual participants — correct the group membership ' +
            'before reporting.',
        ),
      );
    });

    it('writes nothing at all when one entry of a batch is off the roster', async () => {
      arrangeUsers({ homeClass: [STUDENT_A] });

      await expect(
        service.reportAttendance(
          dto([
            { studentId: STUDENT_A, status: 'PRESENT' as never },
            { studentId: STUDENT_B, status: 'PRESENT' as never },
          ]),
          teacher(),
        ),
      ).rejects.toThrow(ForbiddenException);
      expectNothingWritten();
    });

    /** A pupil who had the lesson and is on its roster no longer: Student B, with the mark the register holds. */
    describe('a pupil who has left the lesson', () => {
      const held = (note: string | null = 'sjuk på morgonen') => {
        arrangeUsers({ homeClass: [STUDENT_A] });
        register([{ calendarLessonId: LESSON_ID, studentId: STUDENT_B, status: 'ABSENT', note } as never]);
      };
      const mark = (entry: Record<string, unknown>) =>
        service.reportAttendance(dto([{ studentId: STUDENT_B, ...entry } as never]), teacher());

      it('has a mark already held corrected, keeping its note when none is sent, and nothing written anew', async () => {
        held();

        await expect(mark({ status: 'EXCUSED' })).resolves.toEqual({ created: 0, updated: 1 });

        expect(writes().map((write) => [write.studentId, write.how])).toEqual([[STUDENT_B, 'update']]);
        expect(writes()[0]!.args['data']).toEqual(expect.objectContaining({ status: 'EXCUSED', note: 'sjuk på morgonen' }));
      });

      it.each([
        ['a new note', 'läkarintyg', 'läkarintyg'],
        ['no note, said in so many words', null, null],
      ])('has the note changed when one is sent: %s', async (_case, sent, stored) => {
        held();

        await mark({ status: 'EXCUSED', note: sent });

        expect(writes()[0]!.args['data']).toEqual(expect.objectContaining({ note: stored }));
      });

      it('is sent the mark already held, with no note, and nothing is written', async () => {
        held();

        await expect(mark({ status: 'ABSENT' })).resolves.toEqual({ created: 0, updated: 0 });

        expectNothingWritten();
      });

      it('keeps a newer mark, as every pupil does, and gets no second one where the update finds none', async () => {
        held();
        tx.attendanceRecord.updateMany.mockResolvedValue({ count: 0 });

        await expect(mark({ status: 'PRESENT', recordedAt: '2026-09-01T08:00:00.000Z' })).resolves.toEqual({ created: 0, updated: 0 });

        expect(tx.attendanceRecord.createMany).not.toHaveBeenCalled();
      });

      it('is marked together with the pupils on the roster, and a pupil with no mark still refuses the whole batch', async () => {
        held();

        await expect(
          service.reportAttendance(
            dto([
              { studentId: STUDENT_A, status: 'PRESENT' as never },
              { studentId: STUDENT_B, status: 'LATE' as never },
              { studentId: STUDENT_C, status: 'PRESENT' as never },
            ]),
            teacher(),
          ),
        ).rejects.toThrow(`These students are not on the roster for lesson ${LESSON_ID}: ${STUDENT_C}.`);

        expectNothingWritten();
      });

      it('leaves the note of a pupil on the roster as it was sent: none sent is none held', async () => {
        arrangeRoster([STUDENT_A]);
        register([{ calendarLessonId: LESSON_ID, studentId: STUDENT_A, status: 'PRESENT', note: 'glömde boken' } as never]);

        await service.reportAttendance(dto([{ studentId: STUDENT_A, status: 'LATE' as never }]), teacher());

        expect(writes()[0]!.args['data']).toEqual(expect.objectContaining({ note: null }));
      });
    });
  });

  // -------------------------------------------------------------------------
  // Unreported-absence alert — finding 12
  // -------------------------------------------------------------------------

  describe('unreported-absence alert', () => {
    const reportAbsent = (user = teacher()) =>
      service.reportAttendance(
        dto([{ studentId: STUDENT_A, status: 'ABSENT' as never }]),
        user,
      );

    beforeEach(() => {
      arrangeUsers({
        homeClass: [STUDENT_A],
        named: [{ id: STUDENT_A, firstName: 'Åsa', lastName: 'Åkesson' }],
      });
    });

    it('keeps the time the teacher marked it, not the time it arrived', async () => {
      // A batch can sit in the offline queue for a day. Stamping arrival puts
      // the whole class in the register at one instant hours after the lesson,
      // and the register is what an absence follow-up is read from.
      await service.reportAttendance(
        {
          calendarLessonId: LESSON_ID,
          records: [
            {
              studentId: STUDENT_A,
              status: 'PRESENT' as never,
              recordedAt: '2026-09-01T09:10:00.000Z',
            },
          ],
        } as never,
        teacher(),
      );

      expect(inserted()['recordedAt']).toEqual(new Date('2026-09-01T09:10:00.000Z'));
    });

    it.each([
      ['a time in the future', '2099-01-01T00:00:00.000Z'],
      ['a time older than a school term', '2020-01-01T00:00:00.000Z'],
      ['a value that is not a date at all', 'imorgon'],
    ])('falls back to the server clock for %s', async (_label, recordedAt) => {
      // The device clock is not trusted blindly: these are a broken device,
      // not a teacher who marked attendance in 2099.
      await service.reportAttendance(
        {
          calendarLessonId: LESSON_ID,
          records: [{ studentId: STUDENT_A, status: 'PRESENT' as never, recordedAt }],
        } as never,
        teacher(),
      );

      expect(inserted()['recordedAt']).toEqual(NOW);
    });

    it('stays silent when the pupil was already absent in the register', async () => {
      // The device retries whenever a response is lost. The write is idempotent
      // — one row per (lesson, student) — but the alert was not, so every retry
      // told the guardian about the same absence again. A guardian who is told
      // four times learns to ignore the fifth.
      register([{ calendarLessonId: LESSON_ID, studentId: STUDENT_A, status: 'ABSENT' }]);

      await reportAbsent();

      expect(notifications.notifyUsers).not.toHaveBeenCalled();
      // A replay is answered, not refused, and changes nothing: the register
      // already holds it, and a save without a time of its own is no new mark.
      expectNothingWritten();
    });

    it('leaves a pupil the web sends back unchanged as it was, so a phone mark made before that save still goes in', async () => {
      // The web saves every pupil it lists. Stamped again with the server's
      // clock, the ones nobody touched would keep out a phone mark made
      // before the save and delivered after it.
      arrangeRoster([STUDENT_A, STUDENT_B]);
      register([
        { calendarLessonId: LESSON_ID, studentId: STUDENT_A, status: 'PRESENT' },
        { calendarLessonId: LESSON_ID, studentId: STUDENT_B, status: 'PRESENT' },
      ]);

      await expect(
        service.reportAttendance(
          dto([
            { studentId: STUDENT_A, status: 'PRESENT' as never },
            { studentId: STUDENT_B, status: 'LATE' as never },
          ]),
          teacher(),
        ),
      ).resolves.toEqual({ created: 0, updated: 1 });
      expect(writes().map((write) => write.studentId)).toEqual([STUDENT_B]);
    });

    it('writes a phone mark that says what the register holds, since it carries the moment it was made', async () => {
      arrangeRoster([STUDENT_A]);
      register([{ calendarLessonId: LESSON_ID, studentId: STUDENT_A, status: 'PRESENT' }]);

      await service.reportAttendance(
        {
          calendarLessonId: LESSON_ID,
          records: [{ studentId: STUDENT_A, status: 'PRESENT' as never, recordedAt: '2026-09-01T09:10:00.000Z' }],
        } as never,
        teacher(),
      );
      expect(writes().map((write) => [write.studentId, write.how])).toEqual([[STUDENT_A, 'update']]);
    });

    it('alerts when a correction turns a present pupil absent', async () => {
      // Not a replay — the register said something else a moment ago, and this
      // is the first time anybody could have been told.
      register([{ calendarLessonId: LESSON_ID, studentId: STUDENT_A, status: 'PRESENT' }]);

      await reportAbsent();

      expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
    });

    it("reads this lesson's register, not the pupil's absence from another lesson", async () => {
      // Absent from yesterday's lesson is not already absent from this one:
      // nobody has told the guardian about this lesson yet.
      register([
        { calendarLessonId: 'yesterdays-lesson', studentId: STUDENT_A, status: 'ABSENT' },
      ]);

      await reportAbsent();

      expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
    });

    it('keeps a mark exactly as old as the register accepts', async () => {
      // The limit is inclusive. 120 days to the millisecond is a teacher
      // catching up after a term, not a device with a broken clock.
      const oldest = new Date(NOW.getTime() - 120 * 24 * 60 * 60 * 1000);

      await service.reportAttendance(
        {
          calendarLessonId: LESSON_ID,
          records: [
            { studentId: STUDENT_A, status: 'PRESENT' as never, recordedAt: oldest.toISOString() },
          ],
        } as never,
        teacher(),
      );

      expect(inserted()['recordedAt']).toEqual(oldest);
    });

    it('alerts only the guardians of the pupils marked absent, and says who and when', async () => {
      arrangeUsers({
        homeClass: [STUDENT_A, STUDENT_B],
        named: [
          { id: STUDENT_A, firstName: 'Åsa', lastName: 'Åkesson' },
          { id: STUDENT_B, firstName: 'Bo', lastName: 'Berg' },
        ],
      });

      await service.reportAttendance(
        dto([
          { studentId: STUDENT_A, status: 'ABSENT' as never },
          { studentId: STUDENT_B, status: 'PRESENT' as never },
        ]),
        teacher(),
      );

      expect(notifications.guardiansToTellOfAbsence).toHaveBeenCalledTimes(1);
      expect(notifications.guardiansToTellOfAbsence).toHaveBeenCalledWith(tx, [STUDENT_A]);
      expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      expect(notifications.notifyUsers).toHaveBeenCalledWith(tx, {
        schoolId: SCHOOL_ID,
        userIds: [GUARDIAN_ID],
        type: 'ABSENCE_UNREPORTED',
        meta: { studentId: STUDENT_A, studentName: 'Åsa Åkesson', subjectName: 'Matematik', date: '2026-09-02' },
        email: {
          subject: 'Unreported absence / Oanmäld frånvaro',
          body:
            'Åsa Åkesson was marked absent from Matematik on 2026-09-02 without a prior ' +
            'absence report.\n\nÅsa Åkesson markerades frånvarande från Matematik den ' +
            '2026-09-02 utan föranmäld frånvaro.',
        },
      });
    });

    it('alerts the guardians when no absence report exists', async () => {
      await reportAbsent();

      expectDayAskedOfTheFunction('2026-09-02');
      expect(notifications.notifyUsers).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          schoolId: SCHOOL_ID,
          userIds: [GUARDIAN_ID],
          type: 'ABSENCE_UNREPORTED',
          meta: {
            studentId: STUDENT_A,
            studentName: 'Åsa Åkesson',
            subjectName: 'Matematik',
            date: '2026-09-02',
          },
        }),
      );
    });

    it('stays silent for a full-day report', async () => {
      tx.$queryRaw.mockResolvedValue([
        { studentId: STUDENT_A, startTime: null, endTime: null },
      ]);

      await reportAbsent();

      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('reads a report that gives only one of its times as the whole day', async () => {
      tx.$queryRaw.mockResolvedValue([
        { studentId: STUDENT_A, startTime: wallClock('08:00'), endTime: null },
      ]);

      await reportAbsent();

      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('stays silent when a partial-day report covers the lesson in the school timezone', async () => {
      // 08:00–12:00 local covers a 09:00–09:45 local lesson. Comparing the raw
      // UTC parts makes the report look like it starts at 08:00 against a
      // lesson at 07:00, and the guardian gets an alarm for a morning they
      // reported themselves.
      tx.$queryRaw.mockResolvedValue([
        {
          studentId: STUDENT_A,
          startTime: wallClock('08:00'),
          endTime: wallClock('12:00'),
        },
      ]);

      await reportAbsent();

      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('alerts when the report ends before the lesson starts in local time', async () => {
      // 06:00–08:00 local ends an hour before the lesson. Comparing UTC parts
      // makes it look like it runs 06:00–08:00 against a 07:00 lesson, and a
      // genuinely unreported absence goes unnoticed.
      tx.$queryRaw.mockResolvedValue([
        {
          studentId: STUDENT_A,
          startTime: wallClock('06:00'),
          endTime: wallClock('08:00'),
        },
      ]);

      await reportAbsent();

      expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
    });

    /**
     * A school in UTC, where the conversion must be a no-op. Both ends of the
     * report are pinned: a zone applied to only one of them still shifts the
     * window, so each direction gets its own case.
     */
    describe('at a school whose timezone is UTC', () => {
      beforeEach(() => {
        storeLesson({
          school: { timezone: 'UTC' },
          startsAt: new Date('2026-09-02T09:00:00.000Z'),
          endsAt: new Date('2026-09-02T09:45:00.000Z'),
        });
      });

      it('stays silent for a report inside the lesson', async () => {
        tx.$queryRaw.mockResolvedValue([
          {
            studentId: STUDENT_A,
            startTime: wallClock('09:15'),
            endTime: wallClock('09:30'),
          },
        ]);

        await reportAbsent();

        expect(notifications.notifyUsers).not.toHaveBeenCalled();
      });

      // Touching is not covering: such a report shares an instant with the
      // lesson and not one minute of it.
      it.each([
        ['begins as the lesson ends', '09:45', '12:00'],
        ['ends as the lesson begins', '08:00', '09:00'],
      ])('alerts for a report that %s', async (_label, start, end) => {
        tx.$queryRaw.mockResolvedValue([
          { studentId: STUDENT_A, startTime: wallClock(start), endTime: wallClock(end) },
        ]);

        await reportAbsent();

        expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      });

      it('alerts for a report that begins after the lesson has ended', async () => {
        tx.$queryRaw.mockResolvedValue([
          {
            studentId: STUDENT_A,
            startTime: wallClock('10:30'),
            endTime: wallClock('12:00'),
          },
        ]);

        await reportAbsent();

        expect(notifications.notifyUsers).toHaveBeenCalledTimes(1);
      });
    });

    it('takes the offset from the lesson date, so winter is CET not CEST', async () => {
      // January is +01:00, not the +02:00 that holds in September. A report of
      // 09:30–09:45 overlaps the last quarter of a 09:00–09:45 lesson under CET
      // and misses it entirely under CEST.
      storeLesson({
        date: new Date('2026-01-14T00:00:00.000Z'),
        startsAt: new Date('2026-01-14T08:00:00.000Z'),
        endsAt: new Date('2026-01-14T08:45:00.000Z'),
      });
      tx.$queryRaw.mockResolvedValue([
        {
          studentId: STUDENT_A,
          startTime: wallClock('09:30'),
          endTime: wallClock('09:45'),
        },
      ]);

      await reportAbsent();

      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('tells nobody where the database names no guardian: a pupil of age, or one with none', async () => {
      notifications.guardiansToTellOfAbsence.mockResolvedValue(new Map());

      await reportAbsent();

      expect(notifications.guardiansToTellOfAbsence).toHaveBeenCalledWith(tx, [STUDENT_A]);
      expect(notifications.notifyUsers).not.toHaveBeenCalled();
    });

    it('does not query absence reports when nobody was marked absent', async () => {
      await service.reportAttendance(
        dto([{ studentId: STUDENT_A, status: 'PRESENT' as never }]),
        teacher(),
      );

      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // Reported absences for the list
  // -------------------------------------------------------------------------

  describe('reported absences for the list', () => {
    const STRANGER = '88888888-8888-4888-8888-888888888888';

    it('names the pupils on the roster whose report covers the lesson, and nobody else', async () => {
      arrangeUsers({ homeClass: [STUDENT_A, STUDENT_B, STUDENT_C] });
      tx.$queryRaw.mockResolvedValue([
        // The whole day; 08:00–12:00 local around a 09:00–09:45 lesson;
        // 06:00–08:00 local, which ends an hour before it.
        { studentId: STUDENT_B, startTime: null, endTime: null },
        { studentId: STUDENT_A, startTime: wallClock('08:00'), endTime: wallClock('12:00') },
        { studentId: STUDENT_C, startTime: wallClock('06:00'), endTime: wallClock('08:00') },
        // Away all day, but not in this lesson.
        { studentId: STRANGER, startTime: null, endTime: null },
      ]);

      await expect(service.reportedAbsences(LESSON_ID, teacher())).resolves.toEqual({
        studentIds: [STUDENT_A, STUDENT_B],
      });
      // That their absence was reported, in the läslogg: the stranger, away
      // but not in this lesson, was not answered and is not recorded.
      expect(recordedReads(tx)).toEqual([{ kind: 'ABSENCE_REPORTS', channel: null, ids: [STUDENT_A, STUDENT_B] }]);
      expectDayAskedOfTheFunction('2026-09-02');
      // The register's own list (ACTIVE): active pupils only.
      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: {
          studentGroupId: { in: [PRIMARY_GROUP] },
          id: { in: [STUDENT_B, STUDENT_A, STRANGER] },
          role: 'STUDENT',
          isActive: true,
        },
        select: { id: true, studentGroupId: true },
      });
    });

    describe('Elevlistan i uppföljningen: the list the register shows, so not a pupil a replacing group takes off the lesson', () => {
      // Student A is in SvA7, which replaces the lesson's subject; Student B
      // is in Stöd7, a support group in it that replaces nothing; both are at
      // home in the lesson's class and both reported away for the day.
      const SVA7 = '11111111-1111-4111-8111-cccccccccccc';
      const STOD7 = '11111111-1111-4111-8111-dddddddddddd';
      const SVENSKA = '99999999-9999-4999-8999-999999999990';
      const arrange = (replaces: string | null, lesson: { studentGroupId?: string; subjectId?: string } = {}) => {
        storeLesson({ subjectId: SVENSKA, ...lesson });
        arrangeUsers({ homeClass: [STUDENT_A, STUDENT_B] });
        const groups = [
          { id: SVA7, replacesSubjectId: replaces, academicYearId: 'y', kind: 'TEACHING_GROUP', halfOfId: null },
          { id: STOD7, replacesSubjectId: null, academicYearId: 'y', kind: 'TEACHING_GROUP', halfOfId: null },
          { id: PRIMARY_GROUP, replacesSubjectId: null, academicYearId: 'y', kind: 'CLASS', halfOfId: null },
        ];
        tx.studentGroup.findMany.mockImplementation((query: Query) =>
          answerRows(query.where?.['replacesSubjectId'] ? groups.filter((group) => group.replacesSubjectId !== null) : groups)(query),
        );
        tx.studentGroupMember.findMany.mockImplementation(
          answerRows([
            { studentId: STUDENT_A, studentGroupId: SVA7 },
            { studentId: STUDENT_B, studentGroupId: STOD7 },
          ]),
        );
        tx.$queryRaw.mockResolvedValue([
          { studentId: STUDENT_A, startTime: null, endTime: null },
          { studentId: STUDENT_B, startTime: null, endTime: null },
        ]);
      };

      it('class svenska: the pupil in SvA7 is not named, nor read in the läslogg; the pupil in the support group is', async () => {
        arrange(SVENSKA);
        await expect(service.reportedAbsences(LESSON_ID, teacher())).resolves.toEqual({ studentIds: [STUDENT_B] });
        expect(recordedReads(tx)).toEqual([{ kind: 'ABSENCE_REPORTS', channel: null, ids: [STUDENT_B] }]);
      });

      it("SvA7's own lesson names its pupil", async () => {
        arrange(SVENSKA, { studentGroupId: SVA7 });
        await expect(service.reportedAbsences(LESSON_ID, teacher())).resolves.toEqual({ studentIds: [STUDENT_A] });
      });

      it('a school with no replacing group names both, as before', async () => {
        arrange(null);
        await expect(service.reportedAbsences(LESSON_ID, teacher())).resolves.toEqual({ studentIds: [STUDENT_A, STUDENT_B] });
        expect(recordedReads(tx)).toEqual([{ kind: 'ABSENCE_REPORTS', channel: null, ids: [STUDENT_A, STUDENT_B] }]);
      });
    });

    it('finds a pupil through a teaching group or the participant list too', async () => {
      // B is named on the lesson, and an active pupil (the register's list).
      arrangeUsers({ homeClass: [], named: [{ id: STUDENT_B, firstName: 'Bo', lastName: 'Ek' }] });
      tx.studentGroupMember.findMany.mockResolvedValue([{ studentId: STUDENT_A, studentGroupId: PRIMARY_GROUP }]);
      tx.calendarLessonStudent.findMany.mockResolvedValue([{ studentId: STUDENT_B, calendarLessonId: LESSON_ID }]);
      tx.$queryRaw.mockResolvedValue([
        { studentId: STUDENT_A, startTime: null, endTime: null },
        { studentId: STUDENT_B, startTime: null, endTime: null },
      ]);

      await expect(service.reportedAbsences(LESSON_ID, teacher())).resolves.toEqual({
        studentIds: [STUDENT_A, STUDENT_B],
      });
    });

    it('answers an empty list without asking for the roster when nobody is reported', async () => {
      await expect(service.reportedAbsences(LESSON_ID, teacher())).resolves.toEqual({
        studentIds: [],
      });
      expect(tx.user.findMany).not.toHaveBeenCalled();
    });

    it('refuses a teacher who is not assigned to the lesson before reading any absence', async () => {
      tx.calendarLessonTeacher.findUnique.mockResolvedValue(null);

      await expect(service.reportedAbsences(LESSON_ID, teacher())).rejects.toThrow(
        ForbiddenException,
      );
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it('lets an admin ask for any lesson of the school, through the same function', async () => {
      arrangeUsers({ homeClass: [STUDENT_A] });
      tx.$queryRaw.mockResolvedValue([{ studentId: STUDENT_A, startTime: null, endTime: null }]);

      await expect(
        service.reportedAbsences(LESSON_ID, testUser({ role: Role.SCHOOL_ADMIN })),
      ).resolves.toEqual({ studentIds: [STUDENT_A] });
      expect(tx.calendarLessonTeacher.findUnique).not.toHaveBeenCalled();
      expectDayAskedOfTheFunction('2026-09-02');
    });

    it('throws NotFound when RLS hides the lesson', async () => {
      tx.calendarLesson.findUnique.mockResolvedValue(null);

      await expect(service.reportedAbsences(LESSON_ID, teacher())).rejects.toThrow(
        new NotFoundException(`Calendar lesson not found: ${LESSON_ID}`),
      );
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('the register’s list', () => {
    const LEFT = '88888888-8888-4888-8888-888888888888';
    const STRANGER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const COLLEAGUE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const OTHER_GROUP = '11111111-1111-4111-8111-cccccccccccc';

    const person = (id: string, firstName: string, studentGroupId: string | null, active = true, role = 'STUDENT') => ({
      id,
      firstName,
      lastName: 'Ek',
      email: `${firstName.toLowerCase()}@skola.se`,
      phone: '070-000 00 00',
      role,
      isActive: active,
      studentGroupId,
    });

    /**
     * The rows the reader asks, every filter applied: Ada at home in the
     * lesson's class, Bo a member of the group joined to it, Cy named on the
     * lesson. Leif left the class and the lesson; Tove, a teacher, is wrongly
     * a member of the joined group; Stina is in another class.
     */
    const arrangeWorld = () => {
      storeLesson({ extraGroups: [{ studentGroupId: EXTRA_GROUP }] });
      const users = [
        person(STUDENT_A, 'Ada', PRIMARY_GROUP),
        person(STUDENT_B, 'Bo', OTHER_GROUP),
        person(STUDENT_C, 'Cy', null),
        person(LEFT, 'Leif', PRIMARY_GROUP, false),
        person(COLLEAGUE, 'Tove', null, true, 'TEACHER'),
        person(STRANGER, 'Stina', OTHER_GROUP),
      ];
      const userOf = (id: string) => users.find((user) => user.id === id)!;
      tx.user.findMany.mockImplementation(answerRows(users));
      tx.studentGroupMember.findMany.mockImplementation(
        answerRows(
          [STUDENT_B, LEFT, COLLEAGUE].map((studentId) => ({
            studentId,
            studentGroupId: EXTRA_GROUP,
            student: { role: userOf(studentId).role, isActive: userOf(studentId).isActive },
          })),
        ),
      );
      tx.calendarLessonStudent.findMany.mockImplementation(
        answerRows([STUDENT_C, LEFT, COLLEAGUE].map((studentId) => ({ calendarLessonId: LESSON_ID, studentId }))),
      );
    };

    it('lists the active pupils of the classes attending, their teaching groups and the pupils named, by name only', async () => {
      arrangeWorld();

      const { students } = await service.lessonRoster(LESSON_ID, teacher());

      expect(students.map((student) => student.firstName).sort()).toEqual(['Ada', 'Bo', 'Cy']);
      // A name and an id: the list shows a name and takes a status, so no
      // address or number leaves with it.
      expect(students.find((student) => student.id === STUDENT_A)).toEqual({
        id: STUDENT_A,
        firstName: 'Ada',
        lastName: 'Ek',
      });
      // The läslogg: one ROSTER statement in the read's transaction, naming
      // whom the list named.
      const reads = recordedReads(tx);
      expect(reads.map((read) => read.kind)).toEqual(['ROSTER']);
      expect([...reads[0]!.ids].sort()).toEqual([STUDENT_A, STUDENT_B, STUDENT_C].sort());
    });

    it('asks the one roster reader, for the active pupils, and names only whom it answered', async () => {
      arrangeWorld();

      await service.lessonRoster(LESSON_ID, teacher());

      expect(tx.user.findMany).toHaveBeenCalledWith({
        where: { studentGroupId: { in: [PRIMARY_GROUP, EXTRA_GROUP] }, role: 'STUDENT', isActive: true },
        select: { id: true, studentGroupId: true },
      });
      expect(tx.studentGroupMember.findMany).toHaveBeenCalledWith({
        where: { studentGroupId: { in: [PRIMARY_GROUP, EXTRA_GROUP] }, student: { role: 'STUDENT', isActive: true } },
        select: { studentId: true, studentGroupId: true },
      });
      const names = tx.user.findMany.mock.calls.at(-1)![0] as { where: { id: { in: string[] } } };
      expect([...names.where.id.in].sort()).toEqual([STUDENT_A, STUDENT_B, STUDENT_C].sort());
    });

    it('answers an empty list without asking for names when nobody attends', async () => {
      await expect(service.lessonRoster(LESSON_ID, teacher())).resolves.toEqual({ students: [] });
      expect(tx.user.findMany).toHaveBeenCalledTimes(1);
    });

    it('refuses a teacher who is not assigned to the lesson before reading any pupil', async () => {
      tx.calendarLessonTeacher.findUnique.mockResolvedValue(null);

      await expect(service.lessonRoster(LESSON_ID, teacher())).rejects.toThrow(ForbiddenException);
      expect(tx.user.findMany).not.toHaveBeenCalled();
      expect(tx.studentGroupMember.findMany).not.toHaveBeenCalled();
      expect(recordedReads(tx)).toEqual([]);
    });

    it('lets an admin read any lesson of the school', async () => {
      arrangeWorld();

      const { students } = await service.lessonRoster(LESSON_ID, testUser({ role: Role.SCHOOL_ADMIN }));

      expect(students).toHaveLength(3);
      expect(tx.calendarLessonTeacher.findUnique).not.toHaveBeenCalled();
    });

    it('throws NotFound when RLS hides the lesson', async () => {
      tx.calendarLesson.findUnique.mockResolvedValue(null);

      await expect(service.lessonRoster(LESSON_ID, teacher())).rejects.toThrow(
        new NotFoundException(`Calendar lesson not found: ${LESSON_ID}`),
      );
      expect(tx.user.findMany).not.toHaveBeenCalled();
    });
  });
  describe('the marks a register opens with (Läslogg)', () => {
    const mark = (studentId: string, status: string) => ({
      id: `mark-${studentId}`,
      calendarLessonId: LESSON_ID,
      studentId,
      status,
      recordedAt: new Date('2026-09-02T07:05:00.000Z'),
      note: null,
    });

    it('answers the lesson\'s marks with ISO instants and records ATTENDANCE', async () => {
      tx.attendanceRecord.findMany.mockResolvedValue([mark(STUDENT_A, 'PRESENT'), mark(STUDENT_B, 'ABSENT')]);
      const result = await service.lessonRecords(LESSON_ID, testUser({ role: Role.TEACHER, userId: TEACHER_ID, channel: 'APP' }));
      expect(result.records.map((record) => [record.studentId, record.status, record.recordedAt])).toEqual([
        [STUDENT_A, 'PRESENT', '2026-09-02T07:05:00.000Z'],
        [STUDENT_B, 'ABSENT', '2026-09-02T07:05:00.000Z'],
      ]);
      expect(tx.attendanceRecord.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { calendarLessonId: LESSON_ID } }),
      );
      expect(recordedReads(tx)).toEqual([{ kind: 'ATTENDANCE', channel: 'APP', ids: [STUDENT_A, STUDENT_B] }]);
    });

    it('refuses a teacher not on the lesson before reading a mark, and answers 404 for a lesson RLS hides', async () => {
      tx.calendarLessonTeacher.findUnique.mockResolvedValue(null);
      await expect(service.lessonRecords(LESSON_ID, teacher())).rejects.toThrow(ForbiddenException);
      expect(tx.attendanceRecord.findMany).not.toHaveBeenCalled();
      tx.calendarLesson.findUnique.mockResolvedValue(null);
      await expect(service.lessonRecords(LESSON_ID, testUser({ role: Role.SCHOOL_ADMIN }))).rejects.toThrow(NotFoundException);
      expect(recordedReads(tx)).toEqual([]);
    });
  });

  describe('a class\'s marks over a period (Läslogg)', () => {
    it('reads the home class\'s marks on lessons dated from..to, answers the lesson\'s day bare, and records ATTENDANCE', async () => {
      tx.attendanceRecord.findMany.mockResolvedValue([
        {
          studentId: STUDENT_A,
          status: 'LATE',
          calendarLesson: {
            id: LESSON_ID,
            date: new Date('2026-09-02T00:00:00.000Z'),
            startsAt: new Date('2026-09-02T07:00:00.000Z'),
            endsAt: new Date('2026-09-02T07:45:00.000Z'),
          },
        },
      ]);
      const result = await service.groupRecords(PRIMARY_GROUP, '2026-09-01', '2026-09-30', testUser({ channel: 'WEB' }));
      expect(result.records).toEqual([
        {
          studentId: STUDENT_A,
          status: 'LATE',
          lesson: { id: LESSON_ID, date: '2026-09-02', startsAt: '2026-09-02T07:00:00.000Z', endsAt: '2026-09-02T07:45:00.000Z' },
        },
      ]);
      const [query] = tx.attendanceRecord.findMany.mock.calls[0] as [{ where: unknown; take: number }];
      expect(query.where).toEqual({
        student: { studentGroupId: PRIMARY_GROUP },
        calendarLesson: { schoolId: SCHOOL_ID, date: { gte: new Date('2026-09-01T00:00:00.000Z'), lte: new Date('2026-09-30T00:00:00.000Z') } },
        // UNKNOWN is a mark moved off a lesson (Elevens lektion för dagen), no mark at all.
        status: { not: 'UNKNOWN' },
      });
      expect(query.take).toBe(20_000);
      expect(recordedReads(tx)).toEqual([{ kind: 'ATTENDANCE', channel: 'WEB', ids: [STUDENT_A] }]);
    });

    it('refuses a period that ends before it begins, or runs past 400 days, before reading anything', async () => {
      await expect(service.groupRecords(PRIMARY_GROUP, '2026-09-30', '2026-09-01', testUser())).rejects.toThrow('to must not be before from.');
      await expect(service.groupRecords(PRIMARY_GROUP, '2025-01-01', '2026-09-01', testUser())).rejects.toThrow(/at most 400 days/);
      // 400 days between from and to is 401 dates, and passes: the web's sentence counts dates, so the number it is sent is one more.
      const refused = (await service.groupRecords(PRIMARY_GROUP, '2025-01-01', '2026-02-06', testUser()).catch((error: unknown) => error)) as BadRequestException;
      expect(refused.getResponse()).toEqual(expect.objectContaining({ code: 'RANGE_TOO_LONG', params: { max: 401 } }));
      expect(prisma.withRls).not.toHaveBeenCalled();
    });
  });

  describe('a pupil’s day for the school', () => {
    const DAY = '2026-09-02';
    const own = (id: string, from: string, to: string, over: Record<string, unknown> = {}) => ({
      id,
      date: new Date(`${DAY}T00:00:00.000Z`),
      startsAt: new Date(`${DAY}T${from}:00.000Z`),
      endsAt: new Date(`${DAY}T${to}:00.000Z`),
      status: 'SCHEDULED',
      subjectId: 'subject',
      studentGroupId: PRIMARY_GROUP,
      subject: { name: id, color: null },
      room: null,
      extraGroups: [],
      participants: [],
      ...over,
    });
    const day = (tx: TxMock, lessons: unknown[], marks: unknown[] = [], reports: unknown[] = [], missing: string[] = []) => {
      tx['user']!['findFirst']!.mockResolvedValue({ id: STUDENT_A, studentGroupId: PRIMARY_GROUP });
      tx['studentEnrollment']!['findMany']!.mockResolvedValue([{ validFrom: new Date('2026-08-01T00:00:00.000Z'), validTo: null }]);
      tx['calendarLesson']!['findMany']!.mockReset().mockResolvedValue([]).mockResolvedValueOnce(lessons);
      tx['attendanceRecord']!['findMany']!.mockResolvedValue(marks);
      tx['absenceReport']!['findMany']!.mockResolvedValue(reports);
      tx['school']!['findUnique']!.mockResolvedValue({ timezone: 'Europe/Stockholm' });
      tx.$queryRaw.mockResolvedValue(missing.map((lesson_id) => ({ lesson_id })));
    };
    const admin = () => testUser({ schoolId: SCHOOL_ID, role: Role.SCHOOL_ADMIN });

    it('answers each lesson with its mark, whether a report covers it and whether its register is missing', async () => {
      // 10:00–11:00 in Stockholm on the clock of the report: 08:00–09:00 UTC, which the first lesson meets and the second does not.
      day(
        tx,
        [own('early', '08:00', '08:45'), own('late', '12:00', '12:45'), own('off', '08:00', '08:45', { status: 'CANCELLED' })],
        [{ calendarLessonId: 'early', status: 'ABSENT', note: 'kom inte' }],
        [{ studentId: STUDENT_A, startTime: wallClock('10:00'), endTime: wallClock('11:00') }],
        ['late'],
      );

      const answer = await service.pupilDay(STUDENT_A, DAY, admin());

      expect(answer.lessons.map((l) => [l.lessonId, l.status, l.note, l.covered, l.registerMissing, l.cancelled])).toEqual([
        ['early', 'ABSENT', 'kom inte', true, false, false],
        ['off', null, null, false, false, true],
        ['late', null, null, false, true, false],
      ]);
      expect(answer.lessons[0]).toMatchObject({ subject: 'early', startsAt: `${DAY}T08:00:00.000Z`, endsAt: `${DAY}T08:45:00.000Z` });
      expect(recordedReads(tx).map((read) => [read.kind, read.ids])).toEqual([
        ['ATTENDANCE', [STUDENT_A]],
        ['ABSENCE_REPORTS', [STUDENT_A]],
      ]);
      expect(tx['attendanceRecord']!['findMany']!.mock.calls[0]![0].where).toEqual({
        studentId: STUDENT_A,
        status: { not: 'UNKNOWN' },
        calendarLesson: { schoolId: SCHOOL_ID, date: new Date(`${DAY}T00:00:00.000Z`) },
      });
    });

    it('answers too a lesson the pupil has a mark on though it is theirs no longer', async () => {
      day(tx, [own('mine', '09:00', '09:45')], [{ calendarLessonId: 'left', status: 'PRESENT', note: null }]);
      // The first answer is the pupil's own lessons, the second those asked for by id.
      tx['calendarLesson']!['findMany']!.mockReset()
        .mockResolvedValueOnce([own('mine', '09:00', '09:45')])
        .mockResolvedValueOnce([{ id: 'left', startsAt: new Date(`${DAY}T07:00:00.000Z`), endsAt: new Date(`${DAY}T07:45:00.000Z`), status: 'SCHEDULED', subject: { name: 'Slöjd' } }]);

      const answer = await service.pupilDay(STUDENT_A, DAY, admin());

      expect(answer.lessons.map((l) => [l.lessonId, l.subject, l.status])).toEqual([
        ['left', 'Slöjd', 'PRESENT'],
        ['mine', 'mine', null],
      ]);
      expect(tx['calendarLesson']!['findMany']!.mock.calls[1]![0].where).toEqual({ schoolId: SCHOOL_ID, id: { in: ['left'] } });
    });

    it('reads no report and records nothing where the pupil has no lesson that day', async () => {
      day(tx, []);

      await expect(service.pupilDay(STUDENT_A, DAY, admin())).resolves.toEqual({ lessons: [], classSince: null });

      expect(tx['absenceReport']!['findMany']).not.toHaveBeenCalled();
      expect(recordedReads(tx)).toEqual([]);
    });

    it('asks for the pupil’s own reports and records none where there is none', async () => {
      day(tx, [own('mine', '09:00', '09:45')]);

      await service.pupilDay(STUDENT_A, DAY, admin());

      expect(tx['absenceReport']!['findMany']!.mock.calls[0]![0].where).toEqual({ schoolId: SCHOOL_ID, studentId: STUDENT_A, date: new Date(`${DAY}T00:00:00.000Z`) });
      expect(recordedReads(tx).map((read) => read.kind)).toEqual(['ATTENDANCE']);
    });

    // The roster as the register's write reads it: the home class off Users, a teaching group off its members.
    const roster = (home: string[], teaching: string[]) => {
      tx['user']!['findMany']!.mockImplementation(({ where }: { where: { studentGroupId: { in: string[] } } }) =>
        Promise.resolve(where.studentGroupId.in.filter((group) => home.includes(group)).map((group) => ({ id: STUDENT_A, studentGroupId: group }))),
      );
      tx['studentGroupMember']!['findMany']!.mockImplementation(({ where }: { where: { studentGroupId?: { in: string[] } } }) =>
        Promise.resolve((where.studentGroupId?.in ?? []).filter((group) => teaching.includes(group)).map((group) => ({ studentId: STUDENT_A, studentGroupId: group }))),
      );
    };

    /** A lesson as the marks' second read answers it: one the pupil has a mark on and the week does not show. */
    const other = (id: string, hour: string, group: string) => ({
      id,
      startsAt: new Date(`${DAY}T${hour}:00:00.000Z`),
      endsAt: new Date(`${DAY}T${hour}:45:00.000Z`),
      status: 'SCHEDULED',
      subjectId: 'subject',
      studentGroupId: group,
      subject: { name: id },
      extraGroups: [],
    });

    it('says of each lesson whether the pupil is on its list now, as the register’s write asks it', async () => {
      day(tx, [own('mine', '09:00', '09:45')], [
        { calendarLessonId: 'left', status: 'ABSENT', note: null },
        { calendarLessonId: 'group', status: 'ABSENT', note: null },
      ]);
      tx['calendarLesson']!['findMany']!.mockReset()
        .mockResolvedValueOnce([own('mine', '09:00', '09:45')])
        .mockResolvedValueOnce([other('left', '07', 'the class before'), other('group', '08', 'a teaching group')]);
      roster([PRIMARY_GROUP], ['a teaching group']);

      const answer = await service.pupilDay(STUDENT_A, DAY, admin());

      expect(answer.lessons.map((l) => [l.lessonId, l.onRoster])).toEqual([
        ['left', false],
        ['group', true],
        ['mine', true],
      ]);
      expect(tx['calendarLessonStudent']!['findMany']!.mock.calls[0]![0].where).toEqual({ calendarLessonId: { in: ['left', 'group', 'mine'] }, studentId: { in: [STUDENT_A] } });
    });

    it('has on the list a pupil whom a replacing group takes off the register’s, as the write does', async () => {
      // Reads SvA, which replaces the subject of the class's lesson, and has a mark on that lesson: the register shows them no longer, and its write still takes them.
      day(tx, [], [{ calendarLessonId: 'svenska', status: 'ABSENT', note: null }]);
      tx['calendarLesson']!['findMany']!.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([other('svenska', '08', PRIMARY_GROUP)]);
      tx['studentGroup']!['findMany']!.mockImplementation(({ where }: { where: { replacesSubjectId?: unknown } }) =>
        Promise.resolve(
          where.replacesSubjectId
            ? [{ id: 'sva', replacesSubjectId: 'subject', academicYearId: 'year' }]
            : [{ id: PRIMARY_GROUP, academicYearId: 'year', kind: 'CLASS', halfOfId: null }],
        ),
      );
      roster([PRIMARY_GROUP], ['sva']);

      const answer = await service.pupilDay(STUDENT_A, DAY, admin());

      expect(answer.lessons.map((l) => [l.lessonId, l.onRoster])).toEqual([['svenska', true]]);
    });

    it('says which lessons have ended by now', async () => {
      // NOW is 06:05 UTC on the day.
      day(tx, [own('over', '05:00', '05:45'), own('going', '06:00', '06:45'), own('coming', '12:00', '12:45')]);

      const answer = await service.pupilDay(STUDENT_A, DAY, admin());

      expect(answer.lessons.map((l) => [l.lessonId, l.ended])).toEqual([
        ['over', true],
        ['going', false],
        ['coming', false],
      ]);
    });

    it('says when the present class began where the day asked about is before it, and nothing where the class held the day', async () => {
      const periods = (...rows: Array<[string, string | null]>) =>
        tx['studentEnrollment']!['findMany']!.mockResolvedValue(
          rows.map(([from, to]) => ({ validFrom: new Date(`${from}T00:00:00.000Z`), validTo: to === null ? null : new Date(`${to}T00:00:00.000Z`) })),
        );
      const since = async () => (await service.pupilDay(STUDENT_A, DAY, admin())).classSince;
      day(tx, []);

      periods(['2026-09-03', null]);
      await expect(since()).resolves.toBe('2026-09-03');
      expect(tx['studentEnrollment']!['findMany']!.mock.calls.at(-1)![0].where).toEqual({ schoolId: SCHOOL_ID, studentId: STUDENT_A, studentGroupId: PRIMARY_GROUP });
      periods(['2026-09-02', null]);
      await expect(since()).resolves.toBeNull();
      // Away and back: the earlier time in the class held the day.
      periods(['2026-08-01', '2026-09-03'], ['2026-09-10', null]);
      await expect(since()).resolves.toBeNull();
      periods(['2026-08-01', '2026-09-02'], ['2026-09-10', null]);
      await expect(since()).resolves.toBe('2026-09-10');
      // A class left, and none now.
      periods(['2026-08-01', '2026-09-01']);
      await expect(since()).resolves.toBeNull();
    });

    it('says no class began for a pupil with none', async () => {
      day(tx, []);
      tx['user']!['findFirst']!.mockResolvedValue({ id: STUDENT_A, studentGroupId: null });

      await expect(service.pupilDay(STUDENT_A, DAY, admin())).resolves.toEqual({ lessons: [], classSince: null });
    });

    it('says no pupil where the id is none of the school’s', async () => {
      tx['user']!['findFirst']!.mockResolvedValue(null);

      await expect(service.pupilDay(STUDENT_A, DAY, admin())).rejects.toThrow(NotFoundException);

      expect(tx['user']!['findFirst']!.mock.calls[0]![0].where).toEqual({ id: STUDENT_A, schoolId: SCHOOL_ID, role: Role.STUDENT });
      expect(tx['calendarLesson']!['findMany']).not.toHaveBeenCalled();
    });
  });

  describe('the lessons without a register', () => {
    it('answers the ids the database gives for the date, and records the teachers on those lessons: the page names them', async () => {
      tx.$queryRaw.mockResolvedValue([{ lesson_id: 'lesson-1' }, { lesson_id: 'lesson-2' }]);
      tx.calendarLessonTeacher.findMany.mockResolvedValue([{ teacherId: 'teacher-1' }, { teacherId: 'teacher-2' }, { teacherId: 'teacher-1' }]);
      const user = testUser({ channel: 'WEB' });
      await expect(service.missing('2026-10-16', user)).resolves.toEqual({ lessonIds: ['lesson-1', 'lesson-2'] });
      const [statement] = tx.$queryRaw.mock.calls[0] as [{ strings: string[]; values: unknown[] }];
      expect(statement.strings.join('?')).toContain('app.lessons_without_attendance(?::date)');
      expect(statement.values).toEqual(['2026-10-16']);
      expect(tx.calendarLessonTeacher.findMany).toHaveBeenCalledWith({
        where: { schoolId: user.schoolId, calendarLessonId: { in: ['lesson-1', 'lesson-2'] } },
        select: { teacherId: true },
      });
      expect(recordedReads(tx)).toEqual([{ kind: 'EMPLOYMENT', channel: 'WEB', ids: ['teacher-1', 'teacher-2'] }]);
    });

    it('records nothing when no lesson is listed: nobody is named', async () => {
      tx.$queryRaw.mockResolvedValue([]);
      await expect(service.missing('2026-10-16', testUser())).resolves.toEqual({ lessonIds: [] });
      expect(recordedReads(tx)).toEqual([]);
    });
  });

  describe('the dashboard\'s attendance figure', () => {
    it('counts marks since the day and those present or late, and records nothing: it names nobody', async () => {
      tx.attendanceRecord.groupBy = jest.fn().mockResolvedValue([
        { status: 'PRESENT', _count: { _all: 40 } },
        { status: 'LATE', _count: { _all: 5 } },
        { status: 'ABSENT', _count: { _all: 4 } },
      ]);
      await expect(service.summary('2026-08-26', testUser())).resolves.toEqual({ recorded: 49, present: 45 });
      expect(tx.attendanceRecord.groupBy).toHaveBeenCalledWith({
        by: ['status'],
        where: { recordedAt: { gte: new Date('2026-08-26T00:00:00.000Z') }, status: { not: 'UNKNOWN' } },
        _count: { _all: true },
      });
      expect(recordedReads(tx)).toEqual([]);
    });

    it('does not count a mark of UNKNOWN as recorded: a pupil moved off a lesson is not a second mark (MEDEL-4 of the review of #281)', async () => {
      tx.attendanceRecord.groupBy = jest.fn().mockResolvedValue([{ status: 'PRESENT', _count: { _all: 3 } }]);
      await service.summary('2026-08-26', testUser());
      const [query] = tx.attendanceRecord.groupBy.mock.calls[0] as [{ where: { status?: unknown } }];
      expect(query.where.status).toEqual({ not: 'UNKNOWN' });
    });
  });
});
