import { Prisma } from '@prisma/client';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createdLessons, lunchesWritten, rastsWritten } from '../../test/utils/set-writes';
import * as breather from '../common/breather';
import * as timeUtils from '../common/utils/time';
import {
  createPrismaMock,
  createTxMock,
  testUser,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import {
  CalendarService,
  PUBLISH_NOTE_ROOM_UNAVAILABLE,
  PUBLISH_NOTE_TEACHER_UNAVAILABLE,
  publishWindow,
} from './calendar.service';

const NOW = new Date('2026-08-12T08:00:00.000Z'); // a Wednesday
const YEAR_ID = '44444444-4444-4444-8444-444444444444';
const ML_ID = '55555555-5555-4555-8555-555555555555';
const SUBJECT_ID = '66666666-6666-4666-8666-666666666666';
const GROUP_ID = '77777777-7777-4777-8777-777777777777';
const EXTRA_GROUP_ID = '88888888-8888-4888-8888-888888888888';
const ROOM_ID = '99999999-9999-4999-8999-999999999999';
const TEACHER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CO_TEACHER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const STUDENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
/** The tenant on the default testUser() principal. */
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';

/** A Prisma `@db.Time` value: 1970-01-01 with the wall-clock time in UTC. */
const time = (h: number, m = 0) => new Date(Date.UTC(1970, 0, 1, h, m, 0));
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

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

const same = (a: unknown, b: unknown): boolean =>
  a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;

/** The operators publish filters with: equality, in, not, gte, lte, some. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([column, condition]) => {
    const value = row[column];
    if (value === undefined) return true;
    if (condition === null || typeof condition !== 'object' || condition instanceof Date) {
      return same(value, condition);
    }
    return Object.entries(condition as Row).every(([operator, operand]) => {
      switch (operator) {
        case 'in':
          return (operand as unknown[]).some((candidate) => same(value, candidate));
        case 'not':
          return !same(value, operand);
        case 'gte':
          return value !== null && value >= operand;
        case 'lte':
          return value !== null && value <= operand;
        case 'some':
          return (value as Row[]).some((item) => matches(item, operand));
        default:
          // A to-one relation: the filter applies to the related row.
          return matches(value, { [operator]: operand });
      }
    });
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

/** findUnique over a table. */
const answerUnique =
  (rows: Row[]) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    if (!query.where || Object.keys(query.where).length === 0) {
      throw new Error('Prisma refuses a findUnique without its unique key.');
    }
    const row = rows.find((candidate) => matches(candidate, query.where));
    return Promise.resolve(row ? project(row, query.select) : null);
  };

/** create: the written row, with the database's own columns, as selected. */
const answerCreate =
  (generated: Row) =>
  (query: Query = {}) => {
    refuseEmptySelect(query.select);
    return Promise.resolve(project({ ...generated, ...query.data }, query.select));
  };

describe('CalendarService', () => {
  let service: CalendarService;
  let tx: TxMock;
  let prisma: PrismaMock;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new CalendarService(prisma as unknown as PrismaService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** A Monday-09:00–10:00 template with a single lead teacher. */
  const template = (overrides: Record<string, unknown> = {}) => ({
    id: ML_ID,
    subjectId: SUBJECT_ID,
    studentGroupId: GROUP_ID,
    teacherId: TEACHER_ID,
    coTeacherId: null,
    extraGroups: [],
    participants: [],
    roomId: ROOM_ID,
    dayOfWeek: 1,
    startTime: time(9),
    endTime: time(10),
    ...overrides,
  });

  /** A lov, at the outer level so both the lessons and the meals can use one. */
  const schoolBreakFixture = (overrides: Record<string, unknown> = {}) => ({
    startDate: day('2026-08-10'),
    endDate: day('2026-08-10'),
    minGradeLevel: null,
    maxGradeLevel: null,
    ...overrides,
  });

  const arrangeYear = (overrides: Record<string, unknown> = {}) => {
    tx.academicYear.findUnique.mockImplementation(
      answerUnique([
        {
          id: YEAR_ID,
          startDate: day('2026-08-01'),
          endDate: day('2026-08-31'),
          school: { timezone: 'UTC' },
          ...overrides,
        },
      ]),
    );
  };

  /** A rast row as Prisma hands it back: `@db.Time` values anchored at 1970. */
  const rastRow = (
    overrides: {
      name?: string;
      minGradeLevel?: number;
      maxGradeLevel?: number;
      dayOfWeek?: number | null;
      start?: string;
      end?: string;
    } = {},
  ) => ({
    name: overrides.name ?? 'Förmiddagsrast',
    minGradeLevel: overrides.minGradeLevel ?? 4,
    maxGradeLevel: overrides.maxGradeLevel ?? 6,
    dayOfWeek: overrides.dayOfWeek ?? null,
    startTime: new Date(`1970-01-01T${overrides.start ?? '09:40'}:00.000Z`),
    endTime: new Date(`1970-01-01T${overrides.end ?? '10:00'}:00.000Z`),
  });

  const arrangePublish = (
    templates: Record<string, unknown>[] = [template()],
    {
      existing = [] as Record<string, unknown>[],
      closures = [] as Record<string, unknown>[],
      breaks = [] as Record<string, unknown>[],
      /** Weekly meals, as the solver stored them. */
      sittings = [] as Record<string, unknown>[],
      /** Meals already materialised in the window. */
      existingLunches = [] as Record<string, unknown>[],
      /** Declared rasts, and the groups they are published to. */
      rasts = [] as Record<string, unknown>[],
      groups = [] as Record<string, unknown>[],
    } = {},
  ) => {
    arrangeYear();
    tx.rast.findMany.mockImplementation(answerRows(rasts));
    tx.studentGroup.findMany.mockImplementation(answerRows(groups));
    tx.calendarRast.deleteMany.mockResolvedValue({ count: 0 });
    tx.masterLesson.findMany.mockImplementation(answerRows(templates));
    tx.calendarLesson.findMany.mockImplementation(answerRows(existing));
    tx.availabilityConstraint.findMany.mockImplementation(answerRows(closures));
    tx.schoolBreak.findMany.mockImplementation(answerRows(breaks));
    tx.lunchSitting.findMany.mockImplementation(answerRows(sittings));
    tx.calendarLunch.findMany.mockResolvedValue(existingLunches);
  };

  const dto = (overrides: Record<string, string | undefined> = {}) => ({
    academicYearId: YEAR_ID,
    fromDate: '2026-08-10', // a Monday
    toDate: '2026-08-16', // the following Sunday
    ...overrides,
  });

  describe('counting without writing (countOnly, G2)', () => {
    const closed = (overrides: Record<string, unknown>) => ({
      type: 'UNAVAILABLE',
      userId: null,
      roomId: null,
      studentGroupId: null,
      minGradeLevel: null,
      maxGradeLevel: null,
      startTime: time(0),
      endTime: time(0),
      ...overrides,
    });
    /** Two weeks with one of every answer the walk gives: laid already, off for a lov of some years, cancelled for a teacher, and written. */
    const fortnight = () =>
      arrangePublish(
        [
          template(),
          template({ id: 'tuesdays', studentGroupId: EXTRA_GROUP_ID, teacherId: CO_TEACHER_ID, dayOfWeek: 2 }),
          template({ id: 'wednesdays', studentGroupId: EXTRA_GROUP_ID, dayOfWeek: 3 }),
        ],
        {
          existing: [{ masterLessonId: ML_ID, date: day('2026-08-10'), status: 'SCHEDULED' }],
          breaks: [schoolBreakFixture({ startDate: day('2026-08-17'), endDate: day('2026-08-17'), minGradeLevel: 4, maxGradeLevel: 6 })],
          closures: [closed({ resourceType: 'TEACHER', userId: CO_TEACHER_ID, date: day('2026-08-11') })],
          sittings: [{ studentGroupId: GROUP_ID, dayOfWeek: 1, startTime: time(11), endTime: time(11, 30), startDate: null, endDate: null }],
          rasts: [rastRow()],
          groups: [
            { id: GROUP_ID, gradeLevel: 5, kind: 'CLASS' },
            { id: EXTRA_GROUP_ID, gradeLevel: 9, kind: 'CLASS' },
          ],
        },
      );
    const twoWeeks = () => dto({ toDate: '2026-08-23' });
    const counted = () => service.materialise(tx as never, SCHOOL_ID, twoWeeks(), { countOnly: true });

    it('answers what a publication of the same days would write', async () => {
      fortnight();
      const published = await service.publish(twoWeeks(), testUser());
      expect(published).toMatchObject({ created: 3, cancelled: 1, skipped: 2 });

      fortnight();
      await expect(counted()).resolves.toEqual(published);
    });

    it('writes nothing, and reads neither meals nor rasts', async () => {
      fortnight();

      await counted();

      expect(tx.$executeRaw).not.toHaveBeenCalled();
      expect(tx.calendarRast.deleteMany).not.toHaveBeenCalled();
      expect(tx.lunchSitting.findMany).not.toHaveBeenCalled();
      expect(tx.rast.findMany).not.toHaveBeenCalled();
    });
  });

  describe('publish', () => {
    it('gives the event loop back between the dates it lays, and waits for it', async () => {
      // The walk converts every lesson, meal and rast of a date to the school's time zone, and a läsår is a couple of hundred dates: one stretch of it holds every other request of the API.
      let pauses = 0;
      let pending = false;
      let notWaitedFor = false;
      const spy = jest.spyOn(breather, 'createBreather').mockReturnValue(async () => {
        notWaitedFor ||= pending;
        pending = true;
        await Promise.resolve();
        pending = false;
        pauses += 1;
      });
      arrangePublish();
      arrangeYear({ startDate: day('2026-08-01'), endDate: day('2026-08-31') });

      await service.publish({ academicYearId: YEAR_ID, fromDate: '2026-08-01', toDate: '2026-08-31' }, testUser());

      expect(pauses).toBe(31);
      expect(notWaitedFor).toBe(false);
      spy.mockRestore();
    });

    it('converts each date\'s clock times once however many lessons share them, and gives every row a date of its own', async () => {
      const convert = jest.spyOn(timeUtils, 'zonedTimeToUtc');
      arrangePublish([template(), template({ id: 'another', studentGroupId: EXTRA_GROUP_ID })]);

      await service.publish(dto({ toDate: '2026-08-17' }), testUser()); // two Mondays

      const laid = createdLessons(tx);
      expect(laid).toHaveLength(4);
      // 09:00 and 10:00 of each of the two Mondays.
      expect(convert).toHaveBeenCalledTimes(4);
      expect(new Set(laid.map((lesson) => lesson.startsAt)).size).toBe(4);
      expect(laid.map((lesson) => lesson.startsAt.toISOString()).sort()).toEqual([
        '2026-08-10T09:00:00.000Z',
        '2026-08-10T09:00:00.000Z',
        '2026-08-17T09:00:00.000Z',
        '2026-08-17T09:00:00.000Z',
      ]);
      convert.mockRestore();
    });

    describe('lessons that do not run every week', () => {
      /** August 2026: w32 Mon = 08-03, w33 = 08-10, w34 = 08-17, w35 = 08-24. */
      const wholeMonth = { fromDate: '2026-08-01', toDate: '2026-08-31' };

      const createdDates = () => createdLessons(tx).map((lesson) => lesson.date.toISOString().slice(0, 10));

      it('materializes an odd-week lesson only on odd ISO weeks', async () => {
        arrangePublish([template({ recurrence: 'ODD_WEEKS' })]);
        arrangeYear({ startDate: day('2026-08-01'), endDate: day('2026-08-31') });

        await service.publish({ academicYearId: YEAR_ID, ...wholeMonth }, testUser());

        // Mondays in August 2026 fall in weeks 32, 33, 34, 35 and 36.
        expect(createdDates()).toEqual(['2026-08-10', '2026-08-24']);
      });

      it('materializes an even-week lesson on exactly the other weeks', async () => {
        arrangePublish([template({ recurrence: 'EVEN_WEEKS' })]);
        arrangeYear({ startDate: day('2026-08-01'), endDate: day('2026-08-31') });

        await service.publish({ academicYearId: YEAR_ID, ...wholeMonth }, testUser());

        expect(createdDates()).toEqual(['2026-08-03', '2026-08-17', '2026-08-31']);
      });

      it('together they cover every week exactly once — the point of alternating', async () => {
        // Slöjd on odd weeks and hemkunskap on even weeks share the slot and
        // between them fill it every week, with no week holding both.
        arrangePublish([
          template({ id: 'odd', recurrence: 'ODD_WEEKS' }),
          template({ id: 'even', recurrence: 'EVEN_WEEKS' }),
        ]);
        arrangeYear({ startDate: day('2026-08-01'), endDate: day('2026-08-31') });

        await service.publish({ academicYearId: YEAR_ID, ...wholeMonth }, testUser());

        const perDate = new Map<string, number>();
        for (const date of createdDates()) {
          perDate.set(date, (perDate.get(date) ?? 0) + 1);
        }
        expect([...perDate.keys()].sort()).toEqual([
          '2026-08-03',
          '2026-08-10',
          '2026-08-17',
          '2026-08-24',
          '2026-08-31',
        ]);
        expect([...new Set(perDate.values())]).toEqual([1]);
      });

      it('stops a half-term subject after its end date', async () => {
        arrangePublish([template({ endDate: day('2026-08-17') })]);
        arrangeYear({ startDate: day('2026-08-01'), endDate: day('2026-08-31') });

        await service.publish({ academicYearId: YEAR_ID, ...wholeMonth }, testUser());

        expect(createdDates()).toEqual(['2026-08-03', '2026-08-10', '2026-08-17']);
      });

      it('does not start one before its start date', async () => {
        arrangePublish([template({ startDate: day('2026-08-17') })]);
        arrangeYear({ startDate: day('2026-08-01'), endDate: day('2026-08-31') });

        await service.publish({ academicYearId: YEAR_ID, ...wholeMonth }, testUser());

        expect(createdDates()).toEqual(['2026-08-17', '2026-08-24', '2026-08-31']);
      });

      it('creates nothing at all when the period misses the window entirely', async () => {
        arrangePublish([template({ startDate: day('2027-01-11') })]);
        arrangeYear({ startDate: day('2026-08-01'), endDate: day('2027-06-11') });

        const result = await service.publish(
          { academicYearId: YEAR_ID, ...wholeMonth },
          testUser(),
        );

        expect(createdLessons(tx)).toEqual([]);
        expect(result).toMatchObject({ created: 0 });
      });

      it('leaves a lesson with no recurrence set running every week', async () => {
        arrangePublish([template()]);
        arrangeYear({ startDate: day('2026-08-01'), endDate: day('2026-08-31') });

        await service.publish({ academicYearId: YEAR_ID, ...wholeMonth }, testUser());

        expect(createdDates()).toHaveLength(5);
      });
    });

    it('materializes one dated lesson per matching weekday in the window', async () => {
      arrangePublish();
      const user = testUser();

      await expect(service.publish(dto(), user)).resolves.toEqual({
        created: 1,
        cancelled: 0,
        skipped: 0,
        fromDate: '2026-08-10',
        toDate: '2026-08-16',
      });

      expect(createdLessons(tx)).toHaveLength(1);
      const data = createdLessons(tx)[0]!;
      expect(data).toMatchObject({
        schoolId: SCHOOL_ID,
        masterLessonId: ML_ID,
        subjectId: SUBJECT_ID,
        studentGroupId: GROUP_ID,
        roomId: ROOM_ID,
        date: day('2026-08-10'),
        startsAt: new Date('2026-08-10T09:00:00.000Z'),
        endsAt: new Date('2026-08-10T10:00:00.000Z'),
        status: 'SCHEDULED',
        teachers: {
          create: [{ teacherId: TEACHER_ID, role: 'LEAD' }],
        },
      });
      // Empty relations are omitted entirely, not created as empty lists.
      expect(data.extraGroups).toBeUndefined();
      expect(data.participants).toBeUndefined();
      // And a lesson that runs carries no cancellation note for pupils to read.
      expect(data).not.toHaveProperty('note');
    });

    it('writes createdAt and updatedAt from the API clock, never from now() of the transaction (the feed versions a row by its updatedAt)', async () => {
      // Prisma wrote both columns from `new Date()` in the API process; the calendar feed's LAST-MODIFIED and SEQUENCE are a row's updatedAt "written on the API's clock". The set
      // statements must carry the API's time of each statement: now() is the database's clock at the START of the publication's transaction (a publication of a minute or two
      // gives a row a time before a cancellation saved while it ran) and the database's own clock (a lesson cancelled on an API clock that is ahead of it comes out older).
      arrangePublish([template({ coTeacherId: CO_TEACHER_ID, extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }], participants: [{ studentId: STUDENT_ID }] })], {
        sittings: [{ studentGroupId: GROUP_ID, dayOfWeek: 1, startTime: time(11), endTime: time(12) }],
        rasts: [rastRow()],
        groups: [{ id: GROUP_ID, gradeLevel: 5, kind: 'CLASS' }],
      });
      const at = '2026-08-12T08:01:30.250Z';
      jest.setSystemTime(new Date(at));

      await service.publish(dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }), testUser());

      const statements = tx.$executeRaw.mock.calls.map(([query]) => query as { strings: readonly string[]; values: unknown[] });
      for (const table of ['CalendarLessons', 'CalendarLessonTeachers', 'CalendarLessonGroups', 'CalendarLessonStudents', 'CalendarLunches', 'CalendarRasts']) {
        const statement = statements.find((candidate) => candidate.strings.join('?').includes(`INSERT INTO "${table}"`));
        expect(statement).toBeDefined();
        expect(statement!.strings.join('?')).not.toMatch(/now\(\)/i);
        const stamps = statement!.values.filter((value) => value === at);
        // createdAt on every table, and updatedAt on the three that have one.
        expect(stamps).toHaveLength(['CalendarLessons', 'CalendarLunches', 'CalendarRasts'].includes(table) ? 2 : 1);
      }
      // A meal that is replaced takes the API's clock as its new updatedAt.
      const meal = statements.find((candidate) => candidate.strings.join('?').includes('INSERT INTO "CalendarLunches"'))!.strings.join('?');
      expect(meal).toContain('"updatedAt" = EXCLUDED."updatedAt"');
    });

    it('runs under the caller RLS context with the extended timeout', async () => {
      arrangePublish();
      const user = testUser();

      await service.publish(dto(), user);

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function), {
        timeoutMs: 120_000,
      });
      expect(prisma.withSystemTransaction).not.toHaveBeenCalled();
      expect(prisma.withServicePrincipal).not.toHaveBeenCalled();
    });

    it('claims the läsår\'s publication before it reads anything, and lays nothing when another publication holds it (g560 M-3)', async () => {
      arrangePublish();
      const claim = () => tx.$queryRaw.mock.calls.findIndex(([query]) => String((query as { sql?: string }).sql).includes('pg_try_advisory_xact_lock'));
      await service.publish(dto(), testUser());
      expect(claim()).toBeGreaterThanOrEqual(0);
      expect((tx.$queryRaw.mock.calls[claim()]![0] as { values: unknown[] }).values).toEqual([SCHOOL_ID, YEAR_ID]);
      expect(tx.$queryRaw.mock.invocationCallOrder[claim()]!).toBeLessThan(tx.academicYear.findUnique.mock.invocationCallOrder[0]!);

      tx.$executeRaw.mockClear();
      tx.masterLesson.findMany.mockClear();
      tx.$queryRaw.mockResolvedValue([{ got: false }]);
      await expect(service.publish(dto(), testUser())).rejects.toMatchObject({ response: { code: 'PUBLISH_IN_PROGRESS' } });
      expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });

    it('rejects a principal with no school before opening any transaction', async () => {
      await expect(
        service.publish(dto(), testUser({ schoolId: undefined })),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    it.each([
      ['23505', 'P2002', 'a row that a unique key already holds'],
      ['23503', 'P2003', 'a template that names a subject, a room or a teacher that is gone'],
    ])('answers a %s refusal of the set statements as the nested create did (%s): %s', async (sqlstate, prismaCode) => {
      // A model call's refusal is P2002/P2003, which the HTTP filter turns into 409/400; a raw statement's is P2010, which it turns into 500.
      arrangePublish([template()]);
      const raw = new Prisma.PrismaClientKnownRequestError('Raw query failed.', {
        code: 'P2010',
        clientVersion: 'test',
        meta: { driverAdapterError: { cause: { originalCode: sqlstate, originalMessage: 'refused' } } },
      });
      tx.$executeRaw.mockImplementation(async (query: { strings: readonly string[] }) => {
        if (/INSERT INTO "CalendarLessons"/.test(query.strings.join('?'))) throw raw;
        return 0;
      });

      const refusal = await service.publish(dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }), testUser()).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
      expect((refusal as Prisma.PrismaClientKnownRequestError).code).toBe(prismaCode);
    });

    it('leaves every other refusal of the set statements as it came (row security, a deadlock, a check)', async () => {
      arrangePublish([template()]);
      const raw = new Prisma.PrismaClientKnownRequestError('Raw query failed.', {
        code: 'P2010',
        clientVersion: 'test',
        meta: { driverAdapterError: { cause: { originalCode: '42501', originalMessage: 'new row violates row-level security policy' } } },
      });
      tx.$executeRaw.mockImplementation(async (query: { strings: readonly string[] }) => {
        if (/INSERT INTO "CalendarLessons"/.test(query.strings.join('?'))) throw raw;
        return 0;
      });

      await expect(service.publish(dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }), testUser())).rejects.toBe(raw);
    });

    it('only materializes templates whose weekday falls inside the window', async () => {
      const monday = template();
      const tuesday = template({ id: 'tuesday-template', dayOfWeek: 2 });
      arrangePublish([monday, tuesday]);

      // Single-day window: Monday 2026-08-10 only.
      const result = await service.publish(
        dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }),
        testUser(),
      );

      expect(result).toMatchObject({ created: 1, skipped: 0 });
      expect(createdLessons(tx)).toHaveLength(1);
      expect(createdLessons(tx)[0]!.masterLessonId).toBe(ML_ID);
    });

    it('skips (masterLesson, date) pairs that are already materialized', async () => {
      arrangePublish([template()], {
        existing: [{ masterLessonId: ML_ID, date: day('2026-08-10') }],
      });

      await expect(
        service.publish(dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }), testUser()),
      ).resolves.toMatchObject({ created: 0, skipped: 1 });

      expect(createdLessons(tx)).toEqual([]);
      // The idempotency set is scoped to this year's templates and the window.
      expect(tx.calendarLesson.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            masterLessonId: { in: [ML_ID] },
            date: { gte: day('2026-08-10'), lte: day('2026-08-10') },
          },
        }),
      );
    });

    const closure = (overrides: Record<string, unknown> = {}) => ({
      resourceType: 'STUDENT_GROUP',
      userId: null,
      roomId: null,
      studentGroupId: GROUP_ID,
      minGradeLevel: null,
      maxGradeLevel: null,
      date: day('2026-08-10'),
      startTime: time(0),
      endTime: time(0),
      ...overrides,
    });

    const publishOneDay = () =>
      service.publish(
        dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }),
        testUser(),
      );

    describe('the meals', () => {
      /** A weekly sitting, as the solver stored it. 2026-08-10 is a Monday. */
      const sitting = (overrides: Record<string, unknown> = {}) => ({
        studentGroupId: GROUP_ID,
        dayOfWeek: 1,
        startTime: time(11),
        endTime: time(12),
        ...overrides,
      });

      // The meal is upserted, not created: a sitting that has moved must rewrite
      // the published row rather than be skipped past. `create` is the branch
      // that runs on a first publish, and it is what these assertions describe.
      const lunchData = () => lunchesWritten(tx);

      it('publishes a rast to every class the span reaches', async () => {
        arrangePublish([template()], {
          rasts: [rastRow()],
          groups: [
            { id: GROUP_ID, gradeLevel: 5, kind: 'CLASS' },
            { id: EXTRA_GROUP_ID, gradeLevel: 5, kind: 'CLASS' },
          ],
        });

        await publishOneDay();

        expect(rastsWritten(tx)).toHaveLength(2);
      });

      it('publishes no rast to a teaching group', async () => {
        // A teaching group is nobody's home and has no year of its own. A rast
        // published to it would be a second copy of a break its members already
        // have through their class — the same answer the meal's persist gives.
        arrangePublish([template()], {
          rasts: [rastRow()],
          groups: [
            { id: GROUP_ID, gradeLevel: 5, kind: 'CLASS' },
            // WITH a year, which is the case that discriminates: a null one is
            // already refused by the grade lookup, so a fixture using it would
            // pass with the kind check removed.
            { id: 'g-ma71', gradeLevel: 5, kind: 'TEACHING_GROUP' },
          ],
        });

        await publishOneDay();

        expect(rastsWritten(tx)).toHaveLength(1);
      });

      it('publishes no rast to a class the span does not reach', async () => {
        arrangePublish([template()], {
          rasts: [rastRow({ minGradeLevel: 7, maxGradeLevel: 9 })],
          groups: [{ id: GROUP_ID, gradeLevel: 5, kind: 'CLASS' }],
        });

        await publishOneDay();

        expect(rastsWritten(tx)).toEqual([]);
      });

      it('serves no rast on a day the lov covers', async () => {
        // The same object, the same breakCoversGroup and the same walk the
        // lessons and the meal use. Deriving "which days does this school
        // teach" a second time is how a lov stops being honoured in two
        // surfaces out of three.
        arrangePublish([template()], {
          rasts: [rastRow()],
          groups: [{ id: GROUP_ID, gradeLevel: 5, kind: 'CLASS' }],
          breaks: [schoolBreakFixture()],
        });

        await publishOneDay();

        expect(rastsWritten(tx)).toEqual([]);
      });

      it('keeps a stage\'s other rasts on the day a weekday row replaces one', async () => {
        // The rule that separates a rast from a lunch serving. Replacing every
        // every-day row would publish a Monday missing this stage's afternoon
        // break — silently, to every pupil in it.
        arrangePublish([template()], {
          rasts: [
            rastRow({ name: 'Förmiddag', start: '09:40', end: '10:00' }),
            rastRow({ name: 'Eftermiddag', start: '13:00', end: '13:15' }),
            rastRow({ name: 'Måndag', start: '09:30', end: '09:50', dayOfWeek: 1 }),
          ],
          groups: [{ id: GROUP_ID, gradeLevel: 5, kind: 'CLASS' }],
        });

        await publishOneDay();

        const names = rastsWritten(tx).map((rast) => rast.name);
        expect(names).toEqual(['Måndag', 'Eftermiddag']);
      });

      it('publishes one rast to a class that two stages give a rast at the same minute', async () => {
        arrangePublish([template()], {
          rasts: [
            rastRow({ name: 'Mellanstadiet', start: '09:30', end: '09:45', minGradeLevel: 3, maxGradeLevel: 6 }),
            rastRow({ name: 'Lågstadiet', start: '09:30', end: '10:00', minGradeLevel: 1, maxGradeLevel: 3 }),
          ],
          groups: [{ id: GROUP_ID, gradeLevel: 3, kind: 'CLASS' }],
        });

        await publishOneDay();

        expect(rastsWritten(tx).map((rast) => rast.name)).toEqual(['Lågstadiet']);
        // Equal rows: the first one read is published, so the read has an order.
        expect(tx.rast.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ minGradeLevel: 'asc' }, { id: 'asc' }] }));
      });

      it('clears the window before it writes, so a deleted rast disappears', async () => {
        // An upsert alone keeps a rast the school has REMOVED: nothing would
        // ever delete the row, and a pupil would go on being told about a break
        // that no longer exists. Safe here for the reason it is not safe for a
        // lesson — a CalendarRast carries no attendance and nothing about the
        // past.
        arrangePublish([template()], {
          rasts: [],
          groups: [{ id: GROUP_ID, gradeLevel: 5, kind: 'CLASS' }],
        });

        await publishOneDay();

        const [[call]] = tx.calendarRast.deleteMany.mock.calls as [
          [{ where: { studentGroup: unknown; date: unknown } }],
        ];
        expect(call.where.studentGroup).toEqual({
          is: { academicYearId: YEAR_ID },
        });
        // Scoped to this publish's own window, so republishing one week does
        // not empty another.
        expect(call.where.date).toEqual({
          gte: new Date('2026-08-10T00:00:00.000Z'),
          lte: new Date('2026-08-10T00:00:00.000Z'),
        });
      });

      it('publishes rasts only to the classes of the year being published', async () => {
        // Last year's 5A is a class in åk 5 as well, and would be handed this
        // year's breaks by a query that forgot which year it was asked about.
        arrangePublish([template()], {
          rasts: [rastRow()],
          groups: [
            { id: GROUP_ID, gradeLevel: 5, kind: 'CLASS', academicYearId: YEAR_ID },
            { id: 'last-years-5a', gradeLevel: 5, kind: 'CLASS', academicYearId: 'last-year' },
          ],
        });

        await publishOneDay();

        const classes = rastsWritten(tx).map((rast) => rast.studentGroupId);
        expect(classes).toEqual([GROUP_ID]);
      });

      it("publishes this school's rasts as declared, and no other school's", async () => {
        arrangePublish([template()], {
          rasts: [
            { ...rastRow(), school: { academicYears: [{ id: YEAR_ID }] } },
            {
              ...rastRow({ name: 'Grannskolans rast' }),
              school: { academicYears: [{ id: 'grannskolans-lasar' }] },
            },
          ],
          groups: [{ id: GROUP_ID, gradeLevel: 5, kind: 'CLASS' }],
        });

        await publishOneDay();

        expect(rastsWritten(tx)).toEqual([
          {
            schoolId: SCHOOL_ID,
            studentGroupId: GROUP_ID,
            name: 'Förmiddagsrast',
            date: day('2026-08-10'),
            startsAt: new Date('2026-08-10T09:40:00.000Z'),
            endsAt: new Date('2026-08-10T10:00:00.000Z'),
          },
        ]);
      });

      it('serves every class that eats on the weekday, not only the last one read', async () => {
        arrangePublish([template()], {
          sittings: [sitting(), sitting({ studentGroupId: EXTRA_GROUP_ID })],
        });

        await publishOneDay();

        expect(lunchData().map((meal) => meal.studentGroupId)).toEqual([
          GROUP_ID,
          EXTRA_GROUP_ID,
        ]);
      });

      describe('a class that eats at another time in another part of the läsår', () => {
        // A Monday meal of the autumn (to the Sunday 2026-12-20) at 11:00 and one of the
        // spring (from the Monday 2027-01-11) at 11:30; the weeks between hold none.
        const autumn = sitting({ endDate: day('2026-12-20'), startTime: time(11), endTime: time(11, 30) });
        const spring = sitting({ startDate: day('2027-01-11'), startTime: time(11, 30), endTime: time(12) });
        // The fixture's läsår is August 2026; these weeks are the winter after it.
        const arrange = (sittings: Record<string, unknown>[]) => {
          arrangePublish([template()], { sittings });
          arrangeYear({ endDate: day('2027-06-30') });
        };
        const publishFrom = (fromDate: string, toDate: string) =>
          service.publish(dto({ fromDate, toDate }), testUser());
        const mealOn = (iso: string) =>
          lunchData().find((meal) => (meal.date as Date).getTime() === day(iso).getTime());

        it('lays each Monday’s meal from the sitting that holds that Monday', async () => {
          arrange([autumn, spring]);

          await publishFrom('2026-12-14', '2027-01-17');

          expect(mealOn('2026-12-14')?.startsAt).toEqual(new Date('2026-12-14T11:00:00.000Z'));
          expect(mealOn('2027-01-11')?.startsAt).toEqual(new Date('2027-01-11T11:30:00.000Z'));
          // 20 Dec is a Sunday and the autumn's last day: no Monday of it is outside.
          expect(mealOn('2026-12-21')).toBeUndefined();
          expect(mealOn('2026-12-28')).toBeUndefined();
          expect(mealOn('2027-01-04')).toBeUndefined();
        });

        it('lays one meal for a Monday and never one per sitting of the weekday', async () => {
          arrange([autumn, spring]);

          await publishFrom('2026-12-14', '2027-01-17');

          const mondays = lunchData().map((meal) => (meal.date as Date).toISOString().slice(0, 10));
          expect(mondays).toEqual([...new Set(mondays)]);
          expect(mondays).toEqual(['2026-12-14', '2027-01-11']);
        });

        it('holds both ends of a sitting and the läsår’s own bound for a sitting with no date', async () => {
          arrange([
            sitting({ startDate: day('2026-12-14'), endDate: day('2026-12-20'), startTime: time(10), endTime: time(10, 30) }),
          ]);

          await publishFrom('2026-12-07', '2026-12-27');

          expect(lunchData().map((meal) => (meal.date as Date).toISOString().slice(0, 10))).toEqual(['2026-12-14']);
        });

        it('lays a sitting without dates on every Monday, as it always did', async () => {
          arrange([sitting()]);

          await publishFrom('2026-12-14', '2027-01-17');

          expect(lunchData().map((meal) => (meal.date as Date).toISOString().slice(0, 10))).toEqual([
            '2026-12-14',
            '2026-12-21',
            '2026-12-28',
            '2027-01-04',
            '2027-01-11',
          ]);
        });

        it('reads the dates in the same query that reads the weekday’s sittings', async () => {
          arrange([autumn]);

          await publishFrom('2026-12-14', '2026-12-14');

          expect(tx.lunchSitting.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
              select: expect.objectContaining({ startDate: true, endDate: true }),
            }),
          );
        });
      });

      it('serves only the sittings of the year being published', async () => {
        arrangePublish([template()], {
          sittings: [
            sitting({ academicYearId: YEAR_ID }),
            sitting({ studentGroupId: 'last-years-5a', academicYearId: 'last-year' }),
          ],
        });

        await publishOneDay();

        expect(lunchData().map((meal) => meal.studentGroupId)).toEqual([GROUP_ID]);
      });

      it('materialises no lesson that is set aside on the tray', async () => {
        arrangePublish([template()]);

        await publishOneDay();

        // Excluded at the query, not filtered afterwards: the memory of where
        // a parked lesson was is not a placement, and must not be read as one.
        expect(tx.masterLesson.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({ isParked: false }),
          }),
        );
      });

      it('rewrites a meal whose sitting has moved', async () => {
        // The bug this replaced. Publish read the already-materialised meals
        // into a set and continued past every one, calling it "the same
        // idempotency the lessons get from existingKeys". It is not the same: a
        // CalendarLesson may carry AttendanceRecords, so rewriting one would
        // rewrite what happened; a CalendarLunch carries no attendance, no
        // status and no participants, so a skipped one is simply out of date —
        // and stayed on a pupil's phone for ever.
        arrangePublish([template()], { sittings: [sitting()] });

        await publishOneDay();

        // The meal is an upsert on (class, date): a conflict on those two takes the new clock.
        const statement = tx.$executeRaw.mock.calls.map(([query]) => (query as { strings: readonly string[] }).strings.join('?')).find((text) => /INSERT INTO "CalendarLunches"/.test(text))!;
        expect(statement).toContain('ON CONFLICT ("studentGroupId", "date") DO UPDATE SET "startsAt" = EXCLUDED."startsAt", "endsAt" = EXCLUDED."endsAt"');
        expect(lunchesWritten(tx)).toEqual([
          {
            schoolId: SCHOOL_ID,
            studentGroupId: GROUP_ID,
            date: new Date('2026-08-10T00:00:00.000Z'),
            startsAt: new Date('2026-08-10T11:00:00.000Z'),
            endsAt: new Date('2026-08-10T12:00:00.000Z'),
          },
        ]);
      });

      it('materialises a meal on the weekday its sitting names', async () => {
        arrangePublish([template()], { sittings: [sitting()] });

        await publishOneDay();

        expect(lunchData()).toEqual([
          {
            schoolId: testUser().schoolId,
            studentGroupId: GROUP_ID,
            date: day('2026-08-10'),
            startsAt: new Date('2026-08-10T11:00:00.000Z'),
            endsAt: new Date('2026-08-10T12:00:00.000Z'),
          },
        ]);
      });

      it('writes nothing on a weekday no sitting names', async () => {
        arrangePublish([template()], { sittings: [sitting({ dayOfWeek: 3 })] });

        await publishOneDay();

        expect(lunchesWritten(tx)).toEqual([]);
      });

      it('serves no meal on a lov day', async () => {
        /*
         * The whole reason the meals are dated HERE rather than derived in the
         * portals. "Which days does this school teach" is answered once, by the
         * same breakCoversGroup the lessons ask — three separate derivations is
         * how a lov stops being honoured in two of them.
         */
        arrangePublish([template()], {
          sittings: [sitting()],
          breaks: [schoolBreakFixture()],
        });

        await publishOneDay();

        expect(lunchesWritten(tx)).toEqual([]);
      });

      it('serves no meal to a stage the lov names, and serves the others', async () => {
        // A prao week for åk 9 is a break with a grade span. The years come off
        // the group, exactly as they do for the lessons.
        arrangePublish([template()], {
          sittings: [sitting()],
          breaks: [schoolBreakFixture({ minGradeLevel: 9, maxGradeLevel: 9 })],
        });

        await publishOneDay();

        // GROUP_ID's own year is not 9 in this fixture, so the meal stands.
        expect(lunchesWritten(tx)).toHaveLength(1);
      });

      it('republishes an unchanged window without failing on the unique key', async () => {
        /*
         * This test used to assert the opposite — that an already-materialised
         * meal was SKIPPED — and called it "the same idempotency the lessons get
         * from their existing-key set". Skipping is the right answer for a
         * lesson, which may carry AttendanceRecords a rewrite would falsify. It
         * was the wrong answer here, and it is the bug: a CalendarLunch carries
         * no attendance, no status and no participants, so a skipped one is
         * merely out of date, and a republished week kept last month's lunch
         * time for ever.
         *
         * What survives is the requirement the old test was protecting: a second
         * publish of the same window must not fail on (studentGroupId, date).
         * The unique key now provides that through the upsert instead of
         * through a set this loop had to build and consult.
         */
        arrangePublish([template()], {
          sittings: [sitting()],
          existingLunches: [
            { studentGroupId: GROUP_ID, date: day('2026-08-10') },
          ],
        });

        await publishOneDay();

        expect(lunchesWritten(tx)).toHaveLength(1);
      });

      it('writes the meals even when no lesson falls on the day', async () => {
        // The meal loop runs before the templates are looked up, so a day whose
        // teaching is entirely hand-placed still feeds its classes.
        arrangePublish([template({ dayOfWeek: 3 })], { sittings: [sitting()] });

        await publishOneDay();

        expect(lunchesWritten(tx)).toHaveLength(1);
        expect(createdLessons(tx)).toEqual([]);
      });
    });

    describe('a date the school has already said is not available', () => {
      it('cancels the lesson when the teacher is away, rather than hiding it', async () => {
        // The class is still here and expecting the lesson. A hole in their
        // schedule explains nothing — and the substitute workflow searches the
        // calendar by teacher and date, so a lesson that was never written is
        // invisible to the very process that exists to cover it.
        arrangePublish([template()], {
          closures: [
            closure({
              resourceType: 'TEACHER',
              studentGroupId: null,
              userId: TEACHER_ID,
              startTime: time(8, 30),
              endTime: time(9, 30),
            }),
          ],
        });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 0,
          cancelled: 1,
          skipped: 0,
        });
        const data = createdLessons(tx)[0]!;
        expect(data.status).toBe('CANCELLED');
        expect(data.note).toBe('Inställd: läraren är inte tillgänglig detta datum.');
      });

      it('writes nothing when the class itself is closed', async () => {
        // Nobody is there. There is no lesson to hold, and nobody to cancel
        // one for — which is why a class closure outranks a resource closure.
        arrangePublish([template()], { closures: [closure()] });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 0,
          cancelled: 0,
          skipped: 1,
        });
        expect(createdLessons(tx)).toEqual([]);
      });

      it('reads the closure clock in the school timezone, not in UTC', async () => {
        // The closure is a bare wall clock, the lesson is a real instant.
        // Comparing raw UTC parts is off by the offset — one or two hours every
        // day of the year in Europe/Stockholm — so a closure that covers the
        // lesson locally looks like one that misses it.
        arrangePublish([template()], {
          closures: [
            closure({
              resourceType: 'TEACHER',
              studentGroupId: null,
              userId: TEACHER_ID,
              // Lifted through Europe/Stockholm this lands inside the lesson;
              // read as raw UTC clock parts it lands two hours after it.
              startTime: time(9, 15),
              endTime: time(9, 45),
            }),
          ],
        });

        await expect(publishOneDay()).resolves.toMatchObject({ cancelled: 1 });
      });

      it('leaves the lesson alone when the closure misses its hours', async () => {
        // The control. Without it the test above passes against an
        // implementation that cancels on any closure at all.
        arrangePublish([template()], {
          closures: [
            closure({
              resourceType: 'TEACHER',
              studentGroupId: null,
              userId: TEACHER_ID,
              startTime: time(13, 0),
              endTime: time(14, 0),
            }),
          ],
        });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 1,
          cancelled: 0,
        });
      });

      /*
       * Whose closure it is decides what is written, and only this lesson's own
       * teacher, co-teacher, room or class may decide it. Each case has a
       * neighbour that differs in exactly that.
       */
      const OTHER_TEACHER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      const OTHER_ROOM_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      const away = (overrides: Record<string, unknown>) =>
        closure({ resourceType: 'TEACHER', studentGroupId: null, ...overrides });

      it('cancels the lesson when its co-teacher is away', async () => {
        arrangePublish([template({ coTeacherId: CO_TEACHER_ID })], {
          closures: [away({ userId: CO_TEACHER_ID })],
        });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 0,
          cancelled: 1,
          skipped: 0,
        });
        expect(createdLessons(tx)[0]!).toMatchObject({
          status: 'CANCELLED',
          note: 'Inställd: läraren är inte tillgänglig detta datum.',
        });
      });

      it('leaves the lesson alone when another teacher is away', async () => {
        arrangePublish([template()], { closures: [away({ userId: OTHER_TEACHER_ID })] });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 1,
          cancelled: 0,
          skipped: 0,
        });
      });

      it('cancels the lesson with the room note when its room is closed', async () => {
        // The note is what every pupil and guardian reads, so it says it was
        // the room — not that the teacher could not come.
        arrangePublish([template()], {
          closures: [closure({ resourceType: 'ROOM', studentGroupId: null, roomId: ROOM_ID })],
        });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 0,
          cancelled: 1,
          skipped: 0,
        });
        expect(createdLessons(tx)[0]!).toMatchObject({
          status: 'CANCELLED',
          note: 'Inställd: salen är inte tillgänglig detta datum.',
        });
      });

      it('leaves the lesson alone when another room is closed', async () => {
        arrangePublish([template()], {
          closures: [
            closure({ resourceType: 'ROOM', studentGroupId: null, roomId: OTHER_ROOM_ID }),
          ],
        });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 1,
          cancelled: 0,
          skipped: 0,
        });
      });

      it('records why beside the note: the teacher for a teacher closure, the room for a room closure', async () => {
        // The note is the pupils' text; the cause is the category the
        // timplan's lost minutes are split by (migration 20261009090000).
        arrangePublish([template()], { closures: [away({ userId: TEACHER_ID })] });
        await publishOneDay();
        expect(createdLessons(tx)[0]!).toMatchObject({
          status: 'CANCELLED',
          note: PUBLISH_NOTE_TEACHER_UNAVAILABLE,
          cancelCause: 'TEACHER_UNAVAILABLE',
        });

        tx.$executeRaw.mockClear();
        arrangePublish([template()], {
          closures: [closure({ resourceType: 'ROOM', studentGroupId: null, roomId: ROOM_ID })],
        });
        await publishOneDay();
        expect(createdLessons(tx)[0]!).toMatchObject({
          status: 'CANCELLED',
          note: PUBLISH_NOTE_ROOM_UNAVAILABLE,
          cancelCause: 'ROOM_UNAVAILABLE',
        });
      });

      it('writes no cause on a lesson it schedules', async () => {
        arrangePublish([template()], { closures: [away({ userId: OTHER_TEACHER_ID })] });
        await publishOneDay();
        const data = createdLessons(tx)[0]!;
        expect(data.status).toBe('SCHEDULED');
        expect('cancelCause' in data).toBe(false);
      });

      it('leaves a lesson with no room alone when a closure names no room either', async () => {
        // Idrott on the field has no room, and neither has a teacher closure.
        // Two missing rooms are not the same room.
        arrangePublish([template({ roomId: null })], {
          closures: [away({ userId: OTHER_TEACHER_ID })],
        });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 1,
          cancelled: 0,
          skipped: 0,
        });
      });

      it('leaves the lesson alone when another class is closed', async () => {
        arrangePublish([template()], {
          closures: [closure({ studentGroupId: EXTRA_GROUP_ID })],
        });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 1,
          cancelled: 0,
          skipped: 0,
        });
      });

      it('honours every closure on the date, not only the last one read', async () => {
        arrangePublish([template()], {
          closures: [closure(), away({ userId: OTHER_TEACHER_ID })],
        });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 0,
          cancelled: 0,
          skipped: 1,
        });
      });

      it.each([
        ['ends as the lesson begins', time(8), time(9)],
        ['begins as the lesson ends', time(10), time(11)],
        ['is over before the lesson begins', time(7), time(8)],
      ])('leaves the lesson alone when the closure %s', async (_label, startTime, endTime) => {
        // Touching is not covering, from either side.
        arrangePublish([template()], {
          closures: [away({ userId: TEACHER_ID, startTime, endTime })],
        });

        await expect(publishOneDay()).resolves.toMatchObject({ created: 1, cancelled: 0 });
      });

      /*
       * Only midnight to midnight, or to 23:59, is the whole day. A closure
       * that reaches one edge of the day still has hours, and a lesson outside
       * them is held.
       */
      it.each([
        ['from 13:00 to the end of the day', time(13), time(23, 59), template()],
        ['from midnight until 08:00', time(0), time(8), template()],
        [
          'from midnight until 22:30, against a lesson at 22:45',
          time(0),
          time(22, 30),
          template({ startTime: time(22, 45), endTime: time(23, 30) }),
        ],
      ])('reads a closure %s as part of a day', async (_label, startTime, endTime, lesson) => {
        arrangePublish([lesson], {
          closures: [away({ userId: TEACHER_ID, startTime, endTime })],
        });

        await expect(publishOneDay()).resolves.toMatchObject({ created: 1, cancelled: 0 });
      });

      it('reads no group years when only a teacher is away', async () => {
        arrangePublish([template()], { closures: [away({ userId: OTHER_TEACHER_ID })] });

        await publishOneDay();

        expect(tx.studentGroup.findMany).not.toHaveBeenCalled();
      });

      it('ignores a preference, which is a wish and not a closure', async () => {
        // PREFERRED_FREE is something the solver trades off. Treating it as a
        // closure would silently delete lessons a school only nudged.
        arrangePublish([template()], { closures: [] });

        await publishOneDay();

        const [call] = tx.availabilityConstraint.findMany.mock.calls as [
          [{ where: { type: string } }],
        ];
        expect(call[0].where.type).toBe('UNAVAILABLE');
      });
    });

    describe('a closure for a span of years', () => {
      /** "Åk min–max cannot be taught today", as a GRADE_LEVEL row says it. */
      const yearsClosed = (minGradeLevel: number | null, maxGradeLevel: number | null) =>
        closure({
          resourceType: 'GRADE_LEVEL',
          studentGroupId: null,
          minGradeLevel,
          maxGradeLevel,
        });

      const closedDay = { created: 0, cancelled: 0, skipped: 1 };
      const heldLesson = { created: 1, cancelled: 0, skipped: 0 };

      /*
       * Both edges of a span, and both of its open ends. A class whose own year
       * sits inside is not in school, and nothing is written for it — the
       * answer a STUDENT_GROUP closure gives. A group with no year of its own
       * cannot be shown to be inside any span, and erasing its lesson on a
       * guess is the worse mistake.
       */
      it.each([
        ['inside åk 7–9', 7, 9, 8, closedDay],
        ['at the lower edge of åk 7–9', 7, 9, 7, closedDay],
        ['at the upper edge of åk 7–9', 7, 9, 9, closedDay],
        ['just below åk 7–9', 7, 9, 6, heldLesson],
        ['just above åk 7–9', 7, 9, 10, heldLesson],
        ['inside åk 9 and up', 9, null, 9, closedDay],
        ['below åk 9 and up', 9, null, 8, heldLesson],
        ['inside up to åk 3', null, 3, 3, closedDay],
        ['above up to åk 3', null, 3, 4, heldLesson],
        ['with no year, under up to åk 9', null, 9, null, heldLesson],
      ])('resolves a class %s', async (_label, min, max, gradeLevel, expected) => {
        arrangePublish([template()], {
          closures: [yearsClosed(min, max)],
          groups: [{ id: GROUP_ID, gradeLevel, kind: 'CLASS' }],
        });

        await expect(publishOneDay()).resolves.toMatchObject(expected);
      });

      it("does not read another resource's closure as one for the class's year", async () => {
        // A teacher closure names no span at all. Read as a span of years it
        // would be one that reaches every year, and close the class.
        arrangePublish([template()], {
          closures: [
            yearsClosed(1, 3),
            closure({
              resourceType: 'TEACHER',
              studentGroupId: null,
              userId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            }),
          ],
          groups: [{ id: GROUP_ID, gradeLevel: 8, kind: 'CLASS' }],
        });

        await expect(publishOneDay()).resolves.toMatchObject(heldLesson);
      });
    });

    describe('lov och studiedagar', () => {
      /** A `SchoolBreak` row, as the publish query selects it. */
      const schoolBreak = (overrides: Record<string, unknown> = {}) => ({
        startDate: day('2026-08-10'),
        endDate: day('2026-08-10'),
        minGradeLevel: null,
        maxGradeLevel: null,
        ...overrides,
      });

      /** The template each `create` came from, in the order they were made. */
      const createdIds = () => createdLessons(tx).map((lesson) => lesson.masterLessonId);

      it('writes no lesson at all on a lov day', async () => {
        // Nothing is written and nothing is cancelled: a cancellation says "this
        // lesson was supposed to happen and did not", and on a lov there was
        // never a lesson to hold — the class is not in the building.
        arrangePublish([template()], { breaks: [schoolBreak()] });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 0,
          cancelled: 0,
          skipped: 1,
        });
        expect(createdLessons(tx)).toEqual([]);
      });

      it('takes both edges of the range on the school local date, and stops there', async () => {
        // The trap: a lov is a DATE and a lesson an instant, so in Stockholm
        // (UTC+2 in August) a lesson at 00:15 on the lov's first day is
        // 22:15Z the day BEFORE it, and 00:15 the day after the lov ends is
        // 22:15Z on its last day. Compared as UTC instants the range misses
        // the first lesson and swallows the fourth — one day out in both
        // directions at once. 2026-08-09 is a Sunday, 08-13 a Thursday.
        const early = (id: string, dayOfWeek: number) =>
          template({ id, dayOfWeek, startTime: time(0, 15), endTime: time(1) });
        const late = (id: string, dayOfWeek: number) =>
          template({ id, dayOfWeek, startTime: time(23, 30), endTime: time(23, 59) });

        arrangePublish(
          [
            late('sunday-before', 7), // 08-09 23:30 local = 21:30Z, same day
            early('monday-first', 1), // 08-10 00:15 local = 08-09 22:15Z
            late('wednesday-last', 3), // 08-12 23:30 local = 21:30Z, same day
            early('thursday-after', 4), // 08-13 00:15 local = 08-12 22:15Z
          ],
          {
            breaks: [
              schoolBreak({ startDate: day('2026-08-10'), endDate: day('2026-08-12') }),
            ],
          },
        );
        arrangeYear({ school: { timezone: 'Europe/Stockholm' } });

        await expect(
          service.publish(dto({ fromDate: '2026-08-09', toDate: '2026-08-13' }), testUser()),
        ).resolves.toMatchObject({ created: 2, cancelled: 0, skipped: 2 });

        // Both ends of the lov are inclusive; the days around it are not.
        expect(createdIds()).toEqual(['sunday-before', 'thursday-after']);
      });

      it('outranks a teacher closure — a lov leaves nothing to cancel', async () => {
        arrangePublish([template()], {
          breaks: [schoolBreak()],
          closures: [
            closure({
              resourceType: 'TEACHER',
              studentGroupId: null,
              userId: TEACHER_ID,
              startTime: time(8, 30),
              endTime: time(9, 30),
            }),
          ],
        });

        await expect(publishOneDay()).resolves.toMatchObject({
          created: 0,
          cancelled: 0,
          skipped: 1,
        });
        expect(createdLessons(tx)).toEqual([]);
      });

      it('does not read group years for a school-wide lov', async () => {
        // The common case by far, and it must not cost an extra query.
        arrangePublish([template()], { breaks: [schoolBreak()] });

        await publishOneDay();

        expect(tx.studentGroup.findMany).not.toHaveBeenCalled();
      });

      it('reads group years for a lov that names a span, and takes the group inside it', async () => {
        // Prao för åk 9: the years are only looked up because this row asks.
        arrangePublish([template()], {
          breaks: [schoolBreak({ minGradeLevel: 7, maxGradeLevel: 9 })],
        });
        tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: 8 }]);

        await expect(publishOneDay()).resolves.toMatchObject({ created: 0, skipped: 1 });
        expect(tx.studentGroup.findMany).toHaveBeenCalled();
      });

      /*
       * Both edges of the span, which nothing touched.
       *
       * The fixture uses 7-9 with a group in åk 8, so an inclusive/exclusive
       * slip at either end — or losing the lower bound entirely, which turns a
       * prao för åk 9 into a school-wide lov — passed the whole suite. The two
       * years just outside are here for the same reason: a span that has
       * quietly become unbounded satisfies the two inside on its own.
       */
      it.each([
        ['the lower edge, åk 7', 7, { created: 0, skipped: 1 }],
        ['the upper edge, åk 9', 9, { created: 0, skipped: 1 }],
        ['just below it, åk 6', 6, { created: 1, skipped: 0 }],
        ['just above it, åk 10', 10, { created: 1, skipped: 0 }],
      ])('resolves %s the way the span reads', async (_label, gradeLevel, expected) => {
        arrangePublish([template()], {
          breaks: [schoolBreak({ minGradeLevel: 7, maxGradeLevel: 9 })],
        });
        tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel }]);

        await expect(publishOneDay()).resolves.toMatchObject(expected);
      });

      /*
       * A span open at one end: "åk 7 and up", "up to åk 3". The bound that is
       * there still bounds; the one that is missing reaches as far as the
       * school goes.
       */
      it.each([
        ['åk 7 and up takes a group in åk 8', 7, null, 8, { created: 0, skipped: 1 }],
        ['åk 7 and up leaves a group in åk 4', 7, null, 4, { created: 1, skipped: 0 }],
        ['up to åk 3 takes a group in åk 2', null, 3, 2, { created: 0, skipped: 1 }],
        ['up to åk 3 leaves a group in åk 5', null, 3, 5, { created: 1, skipped: 0 }],
        ['up to åk 9 leaves a group with no year', null, 9, null, { created: 1, skipped: 0 }],
      ])(
        'reads a span open at one end: %s',
        async (_label, minGradeLevel, maxGradeLevel, gradeLevel, expected) => {
          arrangePublish([template()], {
            breaks: [schoolBreak({ minGradeLevel, maxGradeLevel })],
          });
          tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel }]);

          await expect(publishOneDay()).resolves.toMatchObject(expected);
        },
      );

      it('reads group years when any break in the window names a span', async () => {
        // A studiedag for the whole school on the Tuesday and a prao for åk 7–9
        // on the Monday. The first needs no years and the second does; one
        // break asking is enough.
        arrangePublish([template()], {
          breaks: [
            schoolBreak({ startDate: day('2026-08-11'), endDate: day('2026-08-11') }),
            schoolBreak({ minGradeLevel: 7, maxGradeLevel: 9 }),
          ],
        });
        tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: 8 }]);

        await expect(
          service.publish(dto({ fromDate: '2026-08-10', toDate: '2026-08-11' }), testUser()),
        ).resolves.toMatchObject({ created: 0, skipped: 1 });
      });

      it('takes every break on a day, not only the last one read', async () => {
        // A lov for the whole school and a prao for the lower years on the same
        // Monday. The class is in åk 8, so it is the lov that sends it home.
        arrangePublish([template()], {
          breaks: [schoolBreak(), schoolBreak({ minGradeLevel: 1, maxGradeLevel: 3 })],
        });
        tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: 8 }]);

        await expect(publishOneDay()).resolves.toMatchObject({ created: 0, skipped: 1 });
      });

      it('reads no group years for a publish with no breaks, closures or rasts', async () => {
        arrangePublish([template()]);

        await publishOneDay();

        expect(tx.studentGroup.findMany).not.toHaveBeenCalled();
      });

      it('leaves a group outside the span teaching as usual', async () => {
        arrangePublish([template()], {
          breaks: [schoolBreak({ minGradeLevel: 7, maxGradeLevel: 9 })],
        });
        tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: 4 }]);

        await expect(publishOneDay()).resolves.toMatchObject({ created: 1, skipped: 0 });
      });

      it('keeps the lesson for a group with no year of its own', async () => {
        // A nivågrupp cannot be shown to be inside the span, and erasing a
        // lesson on a guess is the worse mistake of the two.
        arrangePublish([template()], {
          breaks: [schoolBreak({ minGradeLevel: 7, maxGradeLevel: 9 })],
        });
        tx.studentGroup.findMany.mockResolvedValue([{ id: GROUP_ID, gradeLevel: null }]);

        await expect(publishOneDay()).resolves.toMatchObject({ created: 1, skipped: 0 });
      });

      it('asks for the breaks that overlap the window, not only those inside it', async () => {
        arrangePublish([template()]);

        await publishOneDay();

        expect(tx.schoolBreak.findMany).toHaveBeenCalledWith({
          where: {
            academicYearId: YEAR_ID,
            // A jullov that began before the window still closes the days of
            // it that fall inside — overlap, not containment.
            startDate: { lte: day('2026-08-10') },
            endDate: { gte: day('2026-08-10') },
          },
          // No `kind`: HOLIDAY and STAFF_DAY suppress identically, so the two
          // arrive here as the same row and there is nothing to branch on.
          // What separates them is what the day means for staff.
          select: {
            startDate: true,
            endDate: true,
            minGradeLevel: true,
            maxGradeLevel: true,
          },
        });
      });
    });

    /*
     * A tioårig läsår (SFS 2025:729): a class's årskurs is one higher than the
     * same åldersband in a nioårig one. The rasts are school-wide and stated in
     * NIOARIG, so the class is read in NIOARIG before its rasts are chosen: a
     * 10A is the 9 a "7–9" binds, a 7A the 6 of "F–6". A dated årskursregel and
     * a lov are the läsår's own, entered for a day of it as its admin reads the
     * classes, so they are compared as they stand — reading them over too would
     * move a prao för åk 10 onto the nines.
     */
    describe('in a tioårig läsår', () => {
      /** Projected by its select: a select without the numbering reads nioårig. */
      const numbered = (gradeNumbering: 'NIOARIG' | 'TIOARIG') => arrangeYear({ gradeNumbering });

      /** The two stadier's rasts, at different times so both can be told apart. */
      const stageRasts = [
        rastRow({ name: 'F–6', minGradeLevel: 0, maxGradeLevel: 6, start: '09:40', end: '10:00' }),
        rastRow({ name: '7–9', minGradeLevel: 7, maxGradeLevel: 9, start: '10:20', end: '10:40' }),
      ];

      const rastsOf = (studentGroupId: string) =>
        rastsWritten(tx)
          .filter((rast) => rast.studentGroupId === studentGroupId)
          .map((rast) => rast.name);

      /*
       * Both edges of both stadier, from both sides of the reform. Specialskolan's
       * last årskurs — 10 in the nioårig numbering, 11 in the tioårig — is in
       * neither span and gets neither, in either.
       */
      it.each([
        ['a tioårig 10A the 7–9 rast', 'TIOARIG', 10, ['7–9']],
        ['a tioårig 8A the 7–9 rast, at its lower edge', 'TIOARIG', 8, ['7–9']],
        ['a tioårig 7A the F–6 rast, at its upper edge', 'TIOARIG', 7, ['F–6']],
        ['a tioårig 1A the F–6 rast, the förskoleklass åldersband', 'TIOARIG', 1, ['F–6']],
        ['a tioårig åk 11 no rast of the two', 'TIOARIG', 11, []],
        ['a nioårig 9A the 7–9 rast', 'NIOARIG', 9, ['7–9']],
        ['a nioårig 7A the 7–9 rast, as it always was', 'NIOARIG', 7, ['7–9']],
        ['a nioårig 6A the F–6 rast', 'NIOARIG', 6, ['F–6']],
        ['a nioårig förskoleklass the F–6 rast', 'NIOARIG', 0, ['F–6']],
        ['a nioårig åk 10 no rast of the two', 'NIOARIG', 10, []],
      ])('publishes to %s', async (_label, gradeNumbering, gradeLevel, expected) => {
        arrangePublish([template()], {
          rasts: stageRasts,
          groups: [{ id: GROUP_ID, gradeLevel, kind: 'CLASS' }],
        });
        numbered(gradeNumbering as 'NIOARIG' | 'TIOARIG');

        await publishOneDay();

        expect(rastsOf(GROUP_ID)).toEqual(expected);
      });

      /*
       * The same closure for 8–10 and the same classes in both numberings: the
       * closure is in the numbering of the läsår its day falls in, and so is the
       * class. Read over into NIOARIG, the 8–10 would be 7–9 and take the 7A.
       */
      it.each([
        ['closes a tioårig 10A', 'TIOARIG', 10, { created: 0, cancelled: 0, skipped: 1 }],
        ['closes a tioårig 8A, at its lower edge', 'TIOARIG', 8, { created: 0, cancelled: 0, skipped: 1 }],
        ['holds a tioårig 7A, which a closure read in NIOARIG would take', 'TIOARIG', 7, { created: 1, cancelled: 0, skipped: 0 }],
        ['holds a tioårig åk 11, above it', 'TIOARIG', 11, { created: 1, cancelled: 0, skipped: 0 }],
        ['closes a nioårig 10, as it always did', 'NIOARIG', 10, { created: 0, cancelled: 0, skipped: 1 }],
        ['holds a nioårig 7A, as it always did', 'NIOARIG', 7, { created: 1, cancelled: 0, skipped: 0 }],
      ])('reads a dated closure for åk 8–10 as the läsår numbers it: %s', async (_label, gradeNumbering, gradeLevel, expected) => {
        arrangePublish([template()], {
          closures: [
            closure({ resourceType: 'GRADE_LEVEL', studentGroupId: null, minGradeLevel: 8, maxGradeLevel: 10 }),
          ],
          groups: [{ id: GROUP_ID, gradeLevel, kind: 'CLASS' }],
        });
        numbered(gradeNumbering as 'NIOARIG' | 'TIOARIG');

        await expect(publishOneDay()).resolves.toMatchObject(expected);
      });

      it('sends a tioårig 10A home on its prao för åk 10, rast and all, and gives the 7A beside it the F–6 rast', async () => {
        // The one walk asks both questions: the lov in the year's own
        // numbering, the rast in NIOARIG. A 10A read as the 9 it is in NIOARIG
        // would stay in school on its own prao and keep a rast; a 7A read as
        // it stands would get the högstadium's.
        arrangePublish([template()], {
          rasts: stageRasts,
          groups: [
            { id: GROUP_ID, gradeLevel: 10, kind: 'CLASS' },
            { id: EXTRA_GROUP_ID, gradeLevel: 7, kind: 'CLASS' },
          ],
          breaks: [schoolBreakFixture({ minGradeLevel: 10, maxGradeLevel: 10 })],
        });
        numbered('TIOARIG');

        await expect(publishOneDay()).resolves.toMatchObject({ created: 0, skipped: 1 });
        expect(rastsOf(GROUP_ID)).toEqual([]);
        expect(rastsOf(EXTRA_GROUP_ID)).toEqual(['F–6']);
      });
    });

    it.each([
      ['00:00-00:00', time(0), time(0)],
      ['00:00-23:59', time(0), time(23, 59)],
    ])(
      'suppresses materialization on a full-day group closure (%s)',
      async (_label, startTime, endTime) => {
        arrangePublish([template()], {
          closures: [
            {
              // The service reads the kind now: the query used to filter on it
              // and throw away everything that was not a whole day, so a
              // teacher or a room marked away was materialised straight over.
              resourceType: 'STUDENT_GROUP',
              userId: null,
              roomId: null,
              studentGroupId: GROUP_ID,
              minGradeLevel: null,
              maxGradeLevel: null,
              date: day('2026-08-10'),
              startTime,
              endTime,
            },
          ],
        });

        await expect(
          service.publish(
            dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }),
            testUser(),
          ),
        ).resolves.toMatchObject({ created: 0, skipped: 1 });
        expect(createdLessons(tx)).toEqual([]);

        expect(tx.availabilityConstraint.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              // Every kind, not only classes: the narrowing to STUDENT_GROUP
              // was the defect. Which kind it is decides what gets written,
              // and that decision belongs in the loop, not in the query.
              type: 'UNAVAILABLE',
              date: { not: null, gte: day('2026-08-10'), lte: day('2026-08-10') },
            },
          }),
        );
      },
    );

    it('ignores partial-day closures and closures for other groups', async () => {
      arrangePublish([template()], {
        closures: [
          // Partial day for this group — does not close the day.
          { studentGroupId: GROUP_ID, date: day('2026-08-10'), startTime: time(8), endTime: time(10) },
          // Full day, but a different group.
          { studentGroupId: EXTRA_GROUP_ID, date: day('2026-08-10'), startTime: time(0), endTime: time(23, 59) },
        ],
      });

      await expect(
        service.publish(dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }), testUser()),
      ).resolves.toMatchObject({ created: 1, skipped: 0 });
    });

    it('writes each lesson once when the window holds more than one batch of them', async () => {
      // The writes go out fifty at a time. Eleven Monday lessons over the five
      // Mondays of August make fifty-five: one full batch and the start of a
      // second, which must not replay the first.
      arrangePublish(
        Array.from({ length: 11 }, (_, index) => template({ id: `monday-${index}` })),
      );

      await expect(
        service.publish(dto({ fromDate: '2026-08-01', toDate: '2026-08-31' }), testUser()),
      ).resolves.toMatchObject({ created: 55 });
      expect(createdLessons(tx)).toHaveLength(55);
    });

    it('dates a lesson on the school\'s day, not on the UTC day (a school east of Greenwich lays Monday 08:00 on a UTC Sunday)', async () => {
      arrangePublish([template({ startTime: time(8), endTime: time(9) })]);
      arrangeYear({ school: { timezone: 'Pacific/Auckland' } });

      await service.publish(dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }), testUser());

      const [row] = createdLessons(tx);
      expect(row!.startsAt).toEqual(new Date('2026-08-09T20:00:00.000Z'));
      expect(row!.date).toEqual(day('2026-08-10'));
    });

    it('clamps an oversized window to the academic year', async () => {
      arrangePublish();

      // Mondays in Aug 2026: 3, 10, 17, 24, 31.
      await expect(
        service.publish(
          dto({ fromDate: '2026-07-01', toDate: '2026-09-15' }),
          testUser(),
        ),
      ).resolves.toEqual({
        created: 5,
        cancelled: 0,
        skipped: 0,
        fromDate: '2026-08-01',
        toDate: '2026-08-31',
      });
    });

    it('defaults the window to today..yearEnd', async () => {
      arrangePublish();

      // NOW is Wed 2026-08-12; remaining Mondays: 17, 24, 31.
      await expect(
        service.publish(dto({ fromDate: undefined, toDate: undefined }), testUser()),
      ).resolves.toEqual({
        created: 3,
        cancelled: 0,
        skipped: 0,
        fromDate: '2026-08-12',
        toDate: '2026-08-31',
      });
    });

    it("defaults the window to the school's today, not UTC's, just after local midnight", async () => {
      arrangePublish();
      arrangeYear({ school: { timezone: 'Europe/Stockholm' } });
      // 00:30 on Tuesday 18 August in Stockholm, and still Monday 17 in UTC:
      // the Monday is yesterday, already held, and is not written again.
      jest.setSystemTime(new Date('2026-08-17T22:30:00.000Z'));

      await expect(
        service.publish(dto({ fromDate: undefined, toDate: undefined }), testUser()),
      ).resolves.toEqual({
        created: 2,
        cancelled: 0,
        skipped: 0,
        fromDate: '2026-08-18',
        toDate: '2026-08-31',
      });
    });

    it('rejects an inverted window without loading the timetable', async () => {
      arrangeYear();

      await expect(
        service.publish(
          dto({ fromDate: '2026-08-20', toDate: '2026-08-10' }),
          testUser(),
        ),
      ).rejects.toThrow('fromDate must not be after toDate.');
      expect(tx.masterLesson.findMany).not.toHaveBeenCalled();
    });

    it('404s on an unknown academic year', async () => {
      tx.academicYear.findUnique.mockResolvedValue(null);

      await expect(service.publish(dto(), testUser())).rejects.toThrow(
        new NotFoundException('Academic year not found.'),
      );
    });

    it('rejects publishing when no master timetable exists', async () => {
      arrangeYear();
      tx.masterLesson.findMany.mockResolvedValue([]);

      await expect(service.publish(dto(), testUser())).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.publish(dto(), testUser())).rejects.toThrow(
        'No master timetable exists for this academic year. Generate a schedule first.',
      );
    });

    it('converts template wall-clock times using the school timezone', async () => {
      arrangePublish();
      arrangeYear({ school: { timezone: 'Europe/Stockholm' } });

      await service.publish(
        dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }),
        testUser(),
      );

      // 09:00 CEST (UTC+2 in August) is 07:00 UTC.
      const data = createdLessons(tx)[0]!;
      expect(data.startsAt).toEqual(new Date('2026-08-10T07:00:00.000Z'));
      expect(data.endsAt).toEqual(new Date('2026-08-10T08:00:00.000Z'));
    });

    it('materializes co-teacher, extra groups and participants, the tenant taken from the lesson they hang on', async () => {
      arrangePublish([
        template({
          coTeacherId: CO_TEACHER_ID,
          extraGroups: [{ studentGroupId: EXTRA_GROUP_ID }],
          participants: [{ studentId: STUDENT_ID }],
        }),
      ]);

      await service.publish(
        dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }),
        testUser(),
      );

      const data = createdLessons(tx)[0]!;
      expect(data.teachers).toEqual({
        create: [
          { teacherId: TEACHER_ID, role: 'LEAD' },
          { teacherId: CO_TEACHER_ID, role: 'ASSISTANT' },
        ],
      });
      expect(data.extraGroups).toEqual({
        create: [{ studentGroupId: EXTRA_GROUP_ID }],
      });
      expect(data.participants).toEqual({
        create: [{ studentId: STUDENT_ID }],
      });
    });

    it('creates an ASSISTANT-only assignment for a co-teacher-only template', async () => {
      arrangePublish([template({ teacherId: null, coTeacherId: CO_TEACHER_ID })]);

      await service.publish(
        dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }),
        testUser(),
      );

      const data = createdLessons(tx)[0]!;
      expect(data.teachers).toEqual({
        create: [{ teacherId: CO_TEACHER_ID, role: 'ASSISTANT' }],
      });
    });

    it('lays a person once when the template names them as both teachers: the unique key would refuse the whole publication', async () => {
      arrangePublish([template({ teacherId: CO_TEACHER_ID, coTeacherId: CO_TEACHER_ID })]);

      await service.publish(
        dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }),
        testUser(),
      );

      expect(createdLessons(tx)[0]!.teachers).toEqual({
        create: [{ teacherId: CO_TEACHER_ID, role: 'LEAD' }],
      });
    });

    it('omits the teachers relation entirely for a teacherless template', async () => {
      arrangePublish([template({ teacherId: null, coTeacherId: null })]);

      await service.publish(
        dto({ fromDate: '2026-08-10', toDate: '2026-08-10' }),
        testUser(),
      );

      expect(createdLessons(tx)[0]!.teachers).toBeUndefined();
    });
  });
});

describe('publishWindow', () => {
  const year = (timezone: string) => ({
    startDate: new Date('2026-08-01T00:00:00.000Z'),
    endDate: new Date('2027-06-30T00:00:00.000Z'),
    timezone,
  });
  const fromDateAt = (instant: string, timezone = 'Europe/Stockholm') =>
    publishWindow(year(timezone), {}, new Date(instant)).fromDate;

  it("starts at 00:30 in Stockholm's summer time on the school's day, which UTC has not reached", () => {
    // CEST is UTC+2: 00:30 on 12 August is 22:30Z on the 11th.
    expect(fromDateAt('2026-08-11T22:30:00.000Z')).toBe('2026-08-12');
  });

  it("starts at 00:30 in Stockholm's winter time on the school's day, which UTC has not reached", () => {
    // CET is UTC+1: 00:30 on 12 November is 23:30Z on the 11th.
    expect(fromDateAt('2026-11-11T23:30:00.000Z')).toBe('2026-11-12');
  });

  it.each([
    ['summer', '2026-08-11T21:30:00.000Z', '2026-08-11'],
    ['winter', '2026-11-11T22:30:00.000Z', '2026-11-11'],
  ])('starts at 23:30 in Stockholm (%s) on that same day, where UTC already is', (_, instant, day) => {
    expect(fromDateAt(instant)).toBe(day);
  });

  it("reads the school's own timezone, not Stockholm's", () => {
    expect(fromDateAt('2026-08-11T22:30:00.000Z', 'UTC')).toBe('2026-08-11');
  });

  it('leaves a start the caller sent as it is, at any hour', () => {
    expect(
      publishWindow(year('Europe/Stockholm'), { fromDate: '2026-08-11' }, new Date('2026-08-11T22:30:00.000Z')),
    ).toEqual({ fromDate: '2026-08-11', toDate: '2027-06-30' });
  });
});
