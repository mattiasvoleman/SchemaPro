import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  createPrismaMock,
  createTxMock,
  testUser,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import { lockingRead, rawSql, transactionsOf, type LockedTable } from '../../test/utils/locking-read';
import type { PrismaService } from '../database/prisma.service';
import type { NotificationsService } from '../notifications/notifications.service';
import { zonedTimeToUtc } from '../common/utils/time';
import { SchoolBreaksService } from './school-breaks.service';
import type {
  ApplySchoolCalendarDto,
  CreateSchoolBreakDto,
  UpdateSchoolBreakDto,
} from './dto/school-break.dto';

const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const YEAR_ID = '99999999-9999-4999-8999-999999999999';
const BREAK_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/** Frozen "now" — 10:00 in Stockholm — so "not yet begun" means the same
 *  thing every run. */
const NOW = new Date('2027-02-10T09:00:00.000Z');
/** A real zone, not UTC: a lesson's start is its local day and clock, as
 *  publish builds it, and a zone that is always +00:00 cannot show a lesson
 *  whose UTC day is not its own. */
const SCHOOL_TIMEZONE = 'Europe/Stockholm';

/** The läsår every range in these tests is measured against. */
const YEAR = {
  startDate: new Date('2026-08-17T00:00:00.000Z'),
  endDate: new Date('2027-06-11T00:00:00.000Z'),
};

/**
 * AcademicYears as a period writer's read of the year has to name it: FOR
 * SHARE, the lock a year PATCH moving the bounds waits on.
 */
const YEARS: LockedTable = {
  name: 'AcademicYears',
  columns: [
    'id', 'schoolId', 'name', 'startDate', 'endDate', 'isActive', 'createdAt',
    'updatedAt',
  ],
  lock: 'FOR SHARE',
};

/** The SQL of that read, as the tagged template sends it. */
const YEAR_READ =
  /SELECT "startDate", "endDate"\s+FROM "AcademicYears"\s+WHERE "id" = \?::uuid\s+FOR SHARE/;

/** The school's publication lock, as a write that closes days takes it (publish-mode.ts enterPublication). */
const LOCK = /app\.enter_publication/;
/** The lessons locked before they are deleted. */
const LESSON_LOCK = /FROM "CalendarLessons" WHERE "id" = ANY\([^)]*\) ORDER BY "id" FOR UPDATE/;

const date = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

const prismaError = (code: string): Prisma.PrismaClientKnownRequestError =>
  new Prisma.PrismaClientKnownRequestError(`Simulated ${code}`, {
    code,
    clientVersion: Prisma.prismaVersion.client,
  });

type Selection = Record<string, unknown>;

/**
 * What Prisma hands back for a `select`: the fields asked for and nothing else,
 * a relation through its own nested `select` (or whole, when it is named
 * without one), and a refusal for a selection with no truthy field in it
 * ("needs at least one truthy value"). A stub that returns the whole row
 * whatever the query asked for lets a read that forgets a field feed
 * `undefined` to the check behind it — and every check in this service passes
 * on `undefined`.
 */
function selected(
  row: Record<string, unknown>,
  select?: Selection,
): Record<string, unknown> {
  if (select === undefined) return row;
  const fields = Object.entries(select).filter(([, value]) => value);
  if (fields.length === 0) {
    throw new Error('Prisma: a `select` needs at least one truthy value.');
  }
  return Object.fromEntries(
    fields.map(([field, value]) => {
      const nested = (value as { select?: Selection }).select;
      const related = row[field];
      if (!nested) return [field, related];
      return [
        field,
        Array.isArray(related)
          ? related.map((entry: Record<string, unknown>) => selected(entry, nested))
          : selected(related as Record<string, unknown>, nested),
      ];
    }),
  );
}

/** A `findUnique` that finds `row` by its id, and nothing by anything else. */
const byId =
  (id: string, row: Record<string, unknown>) =>
  ({ where, select }: { where?: { id?: string }; select?: Selection }) => {
    if (where?.id === undefined) {
      throw new Error('Prisma: findUnique needs a unique field in `where`.');
    }
    return Promise.resolve(where.id === id ? selected(row, select) : null);
  };

/** A stored break, as `create`/`update` hand it back from the database. */
const storedBreak = (overrides: Record<string, unknown> = {}) => ({
  id: BREAK_ID,
  schoolId: SCHOOL_ID,
  academicYearId: YEAR_ID,
  name: 'Sportlov',
  kind: 'HOLIDAY',
  startDate: date('2027-02-22'),
  endDate: date('2027-02-26'),
  minGradeLevel: null,
  maxGradeLevel: null,
  ...overrides,
});

// ---------------------------------------------------------------------------
// A calendar the delete actually runs against.
//
// Asserting the `where` object literally would prove the service builds the
// filter someone typed, which is the same thing twice — rename `status` to
// `state` in both places and the test still passes while every lesson in the
// school survives. So the fixtures below are filtered BY the where clause the
// service produced, and the tests name the lessons that must be gone.
//
// The interpreter understands exactly the keys this service emits and THROWS on
// anything else. That is the point: dropping a protection makes extra lessons
// disappear and fails a test, and adding a condition the interpreter has never
// heard of fails loudly instead of being silently ignored.
// ---------------------------------------------------------------------------

interface FixtureLesson {
  id: string;
  /** The school's local day, as the DATE column holds it. */
  date: string;
  /** Its local clock; `startsAt` is the two read in the school's zone. */
  time: string;
  status: string;
  hasAttendance: boolean;
  gradeLevel: number | null;
  /** Added by hand to the day. */
  added?: boolean;
  /** Booked vikarier. */
  substitutes?: string[];
}

const lesson = (overrides: Partial<FixtureLesson>): FixtureLesson => ({
  id: 'lesson',
  date: '2027-02-23',
  time: '08:00',
  status: 'SCHEDULED',
  hasAttendance: false,
  gradeLevel: 8,
  ...overrides,
});

function matches(
  where: Record<string, unknown>,
  row: FixtureLesson,
): boolean {
  let keep = true;
  for (const [key, condition] of Object.entries(where)) {
    switch (key) {
      case 'id':
        keep &&= (condition as { in: string[] }).in.includes(row.id);
        break;
      case 'OR':
        keep &&= (condition as Record<string, unknown>[]).some((arm) => matches(arm, row));
        break;
      case 'schoolId':
        keep &&= condition === SCHOOL_ID;
        break;
      case 'date': {
        const { gte, lte, ...rest } = condition as {
          gte: Date;
          lte: Date;
        } & Record<string, unknown>;
        if (Object.keys(rest).length > 0) {
          throw new Error(`Unhandled date condition: ${Object.keys(rest)}`);
        }
        keep &&= date(row.date) >= gte && date(row.date) <= lte;
        break;
      }
      case 'startsAt': {
        const { gt, ...rest } = condition as { gt: Date } & Record<string, unknown>;
        if (Object.keys(rest).length > 0 || !(gt instanceof Date)) {
          throw new Error(`Unhandled startsAt condition: ${JSON.stringify(condition)}`);
        }
        keep &&= zonedTimeToUtc(row.date, row.time, SCHOOL_TIMEZONE) > gt;
        break;
      }
      case 'status':
        keep &&= row.status === condition;
        break;
      case 'attendanceRecords':
        expect(condition).toEqual({ none: {} });
        keep &&= !row.hasAttendance;
        break;
      case 'studentGroup': {
        const { gte, lte } = (
          condition as { is: { gradeLevel: { gte: unknown; lte: unknown } } }
        ).is.gradeLevel;
        // Prisma refuses a null bound on an Int filter, so a half-stated span
        // that reaches the delete as one is a failed request, not a filter.
        if (typeof gte !== 'number' || typeof lte !== 'number') {
          throw new Error(`A grade filter needs two numeric bounds, got ${gte} and ${lte}`);
        }
        // NULL is not a number and matches neither bound — the behaviour the
        // service relies on for teaching groups, restated here rather than
        // inherited, so the fixture cannot pass by accident.
        keep &&=
          row.gradeLevel !== null && row.gradeLevel >= gte && row.gradeLevel <= lte;
        break;
      }
      default:
        throw new Error(`The delete filter grew a condition tests do not know: ${key}`);
    }
  }
  return keep;
}

describe('SchoolBreaksService', () => {
  let service: SchoolBreaksService;
  let tx: TxMock;
  let prisma: PrismaMock;
  /** Whatever survived the last purge, in fixture order. */
  let survivors: FixtureLesson[];
  /** The years the read of the bounds can find: none until a test stores one. */
  let years: Record<string, unknown>[];
  /** The read of the year's bounds. */
  let queryRaw: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    service = new SchoolBreaksService(prisma as unknown as PrismaService);
    survivors = [];
    years = [];
    // The auto-vivifying mock would hand back a model proxy for `$queryRaw`,
    // and a proxy is not callable. It answers as the table would, from the
    // year a test stored, and throws on a read that takes another lock or
    // none. A year nobody stored is one RLS hides.
    queryRaw = jest.fn((...call: unknown[]) =>
      Promise.resolve(LOCK.test(rawSql(call)) ? [{ mode: 'DIRECT' }] : LESSON_LOCK.test(rawSql(call)) ? [] : lockingRead(YEARS, years, call)),
    );
    Object.assign(tx, { $queryRaw: queryRaw });
    tx.calendarLesson.deleteMany.mockResolvedValue({ count: 0 });
  });

  /** The read of the year's bounds among the raw statements, and where in the order of calls it came. */
  const yearReadAt = (): number => queryRaw.mock.calls.findIndex((call) => YEAR_READ.test(rawSql(call)));

  /** The läsår, stored where the read of the bounds finds it by its own id. */
  const givenYear = (): void => {
    years = [
      { id: YEAR_ID, schoolId: SCHOOL_ID, name: '2026/2027', isActive: true, ...YEAR },
    ];
  };

  afterEach(() => {
    jest.useRealTimers();
  });

  /** A calendar the service's own filter runs over, when it reads what a lov takes and when it deletes it. */
  const givenCalendar = (lessons: FixtureLesson[]): void => {
    survivors = lessons;
    tx.calendarLesson.findMany.mockImplementation(({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(
        survivors
          .filter((row) => matches(where, row))
          .map((row) => ({
            id: row.id,
            date: date(row.date),
            startsAt: zonedTimeToUtc(row.date, row.time, SCHOOL_TIMEZONE),
            addedAt: row.added ? date(row.date) : null,
            movedFromDate: null,
            subject: { name: 'Matematik' },
            studentGroup: { name: row.id, gradeLevel: row.gradeLevel },
            teachers: (row.substitutes ?? []).map((teacherId) => ({ teacherId, role: 'SUBSTITUTE' })),
            studentGroupId: 'g',
            roomId: null,
            subjectId: 's',
          })),
      ),
    );
    tx.calendarLesson.deleteMany.mockImplementation(
      ({ where }: { where: Record<string, unknown> }) => {
        const deleted = survivors.filter((row) => matches(where, row));
        survivors = survivors.filter((row) => !deleted.includes(row));
        return Promise.resolve({ count: deleted.length });
      },
    );
  };

  const dto = (
    overrides: Partial<CreateSchoolBreakDto> = {},
  ): CreateSchoolBreakDto => ({
    academicYearId: YEAR_ID,
    name: 'Sportlov',
    startDate: '2027-02-22',
    endDate: '2027-02-26',
    ...overrides,
  });

  describe('create', () => {
    it('stores an inclusive, school-wide range', async () => {
      givenYear();
      tx.schoolBreak.create.mockResolvedValue(storedBreak());
      const user = testUser();

      await service.create(dto(), user);

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function), { timeoutMs: 60_000 });
      expect(tx.schoolBreak.create).toHaveBeenCalledWith({
        data: {
          schoolId: SCHOOL_ID,
          academicYearId: YEAR_ID,
          name: 'Sportlov',
          startDate: date('2027-02-22'),
          endDate: date('2027-02-26'),
          minGradeLevel: null,
          maxGradeLevel: null,
        },
      });
    });

    it('stores the grade span it was given, and the kind', async () => {
      /*
       * Nothing checked this, and the failure is not small: a prao for åk 9
       * whose span is dropped on the way in becomes a SCHOOL-WIDE lov, and the
       * purge that runs a line later deletes every group's lessons for that
       * week. The row above only ever asserted the school-wide shape, which is
       * exactly what the bug produces.
       */
      givenYear();
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({ kind: 'STAFF_DAY', minGradeLevel: 7, maxGradeLevel: 9 }),
      );

      await service.create(
        dto({ kind: 'STAFF_DAY', minGradeLevel: 7, maxGradeLevel: 9 }),
        testUser(),
      );

      const { data } = tx.schoolBreak.create.mock.calls[0][0];
      expect(data).toMatchObject({
        kind: 'STAFF_DAY',
        minGradeLevel: 7,
        maxGradeLevel: 9,
      });
    });

    it('keeps a zero lower bound, which is a real year and not an absent one', async () => {
      // Förskoleklass is grade 0, and `0 || null` is null. A span written that
      // way silently widens "åk 0-3" into a school-wide lov.
      givenYear();
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({ minGradeLevel: 0, maxGradeLevel: 3 }),
      );

      await service.create(dto({ minGradeLevel: 0, maxGradeLevel: 3 }), testUser());

      const { data } = tx.schoolBreak.create.mock.calls[0][0];
      expect(data.minGradeLevel).toBe(0);
      expect(data.maxGradeLevel).toBe(3);
    });

    it('answers with the range as dates, not as invented midnight instants', async () => {
      givenYear();
      tx.schoolBreak.create.mockResolvedValue(storedBreak());

      await expect(service.create(dto(), testUser())).resolves.toMatchObject({
        startDate: '2027-02-22',
        endDate: '2027-02-26',
      });
    });

    // AcademicYearsService.update counts the lov outside the bounds it is about
    // to store, and this create measures the range against the bounds it
    // reads. withRls runs READ COMMITTED, so read without a lock the two pass
    // each other: the PATCH counts before the lov commits, the lov reads the
    // bounds before the PATCH commits, and both land a lov outside its year,
    // where it no longer keeps lessons out of the week it closes. FOR SHARE is
    // what the PATCH's FOR NO KEY UPDATE waits on, and it holds only while the
    // transaction that took it is open.
    it('reads the year FOR SHARE, in the transaction that stores the lov', async () => {
      givenYear();
      tx.schoolBreak.create.mockResolvedValue(storedBreak());
      const ranIn = transactionsOf(prisma);
      const readIn = ranIn(queryRaw);
      const createdIn = ranIn(tx.schoolBreak.create);

      await service.create(dto(), testUser());

      // The publication lock and then the year, both in the one transaction.
      expect(readIn).toEqual([expect.stringMatching(/^withRls#\d+$/), readIn[0]]);
      expect(createdIn).toEqual([readIn[0]]);
      expect(rawSql(queryRaw.mock.calls[0]!)).toMatch(LOCK);
      const call = queryRaw.mock.calls[yearReadAt()]!;
      expect(rawSql(call)).toMatch(YEAR_READ);
      expect(call.slice(1)).toEqual([YEAR_ID]);
      expect(queryRaw.mock.invocationCallOrder[yearReadAt()]).toBeLessThan(
        tx.schoolBreak.create.mock.invocationCallOrder[0],
      );
      // Nothing is read through the client before the lock either.
      expect(queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.schoolBreak.findMany.mock.invocationCallOrder[0]!);
    });

    it('refuses a range that reaches past the end of the läsår', async () => {
      givenYear();

      await expect(
        service.create(
          dto({ startDate: '2027-06-08', endDate: '2027-06-20' }),
          testUser(),
        ),
      ).rejects.toThrow(
        // Names the field and the year's own bounds: the admin has to know
        // which date picker to move, and how far.
        new BadRequestException(
          'endDate must fall inside the academic year (2026-08-17 to 2027-06-11).',
        ),
      );
      expect(tx.schoolBreak.create).not.toHaveBeenCalled();
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses a range that starts before the läsår does', async () => {
      givenYear();

      // The whole point of the containment check: this lov belongs to LAST
      // year, and saving it would delete a week of that year's lessons.
      await expect(
        service.create(
          dto({ startDate: '2026-02-22', endDate: '2026-02-26' }),
          testUser(),
        ),
      ).rejects.toThrow(BadRequestException);
      expect(tx.schoolBreak.create).not.toHaveBeenCalled();
    });

    it('accepts a range that ends exactly on the last day of the läsår', async () => {
      givenYear();
      tx.schoolBreak.create.mockResolvedValue(storedBreak());

      // Both bounds are inclusive; the last day of the year is inside it.
      await expect(
        service.create(
          dto({ startDate: '2027-06-11', endDate: '2027-06-11' }),
          testUser(),
        ),
      ).resolves.toBeDefined();
    });

    it('accepts a range that starts exactly on the first day of the läsår', async () => {
      // The other inclusive edge: uppstartsdagar on the year's very first day.
      givenYear();
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({ startDate: date('2026-08-17'), endDate: date('2026-08-18') }),
      );

      await expect(
        service.create(
          dto({ startDate: '2026-08-17', endDate: '2026-08-18' }),
          testUser(),
        ),
      ).resolves.toBeDefined();
    });

    it('refuses an end before its start instead of letting the CHECK 500', async () => {
      givenYear();

      await expect(
        service.create(
          dto({ startDate: '2027-02-26', endDate: '2027-02-22' }),
          testUser(),
        ),
      ).rejects.toThrow(new BadRequestException('endDate must not be before startDate.'));
      expect(tx.schoolBreak.create).not.toHaveBeenCalled();
    });

    it('refuses half a year span', async () => {
      await expect(
        service.create(dto({ minGradeLevel: 9 }), testUser()),
      ).rejects.toThrow(
        new BadRequestException('State both minGradeLevel and maxGradeLevel, or neither.'),
      );
      // Refused before the transaction opens: nothing about the year is even
      // asked, so a malformed span cannot cost a round trip.
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    it('refuses an inverted year span', async () => {
      await expect(
        service.create(
          dto({ minGradeLevel: 9, maxGradeLevel: 4 }),
          testUser(),
        ),
      ).rejects.toThrow(
        new BadRequestException('minGradeLevel must not be greater than maxGradeLevel.'),
      );
    });

    it('says nothing about a year RLS hides, and lets the FK refuse it', async () => {
      // No year stored: the read of the bounds finds no row, which is what a
      // year belonging to another school reads as.
      tx.schoolBreak.create.mockRejectedValue(prismaError('P2003'));

      // Not 400 "outside its year": that answer would confirm the year exists.
      await expect(service.create(dto(), testUser())).rejects.toThrow(
        ConflictException,
      );
      expect(tx.schoolBreak.create).toHaveBeenCalled();
    });

    it('rejects a principal with no school', async () => {
      await expect(
        service.create(dto(), testUser({ schoolId: undefined })),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.withRls).not.toHaveBeenCalled();
    });
  });

  describe('the lessons a break throws away', () => {
    beforeEach(() => {
      givenYear();
    });

    it('removes the future scheduled lessons inside the range and nothing else', async () => {
      tx.schoolBreak.create.mockResolvedValue(storedBreak());
      const inside = lesson({ id: 'inside', date: '2027-02-23' });
      const firstDay = lesson({ id: 'first-day', date: '2027-02-22' });
      const lastDay = lesson({ id: 'last-day', date: '2027-02-26' });
      const dayBefore = lesson({ id: 'day-before', date: '2027-02-21' });
      const dayAfter = lesson({ id: 'day-after', date: '2027-02-27' });
      givenCalendar([inside, firstDay, lastDay, dayBefore, dayAfter]);

      const result = await service.create(dto(), testUser());

      // Both ends inclusive: the day the lov starts and the day it ends go.
      expect(result.removedCalendarLessons).toBe(3);
      expect(survivors.map((row) => row.id)).toEqual([
        'day-before',
        'day-after',
      ]);
    });

    it('leaves the protected lessons standing', async () => {
      tx.schoolBreak.create.mockResolvedValue(storedBreak());
      const ordinary = lesson({ id: 'ordinary' });
      const cancelled = lesson({ id: 'cancelled', status: 'CANCELLED' });
      const completed = lesson({ id: 'completed', status: 'COMPLETED' });
      const registered = lesson({ id: 'registered', hasAttendance: true });
      givenCalendar([ordinary, cancelled, completed, registered]);

      const result = await service.create(dto(), testUser());

      // What already happened, was cancelled by hand, or had a register taken
      // against it is a record of the school's day and is not a lov's to edit.
      expect(result.removedCalendarLessons).toBe(1);
      expect(survivors.map((row) => row.id)).toEqual([
        'cancelled',
        'completed',
        'registered',
      ]);
    });

    it('leaves what has begun of a lov that started before today, and takes the rest', async () => {
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({
          startDate: date('2027-02-08'),
          endDate: date('2027-02-12'),
        }),
      );
      const beforeToday = lesson({ id: 'before-today', date: '2027-02-09' });
      const thisMorning = lesson({ id: 'this-morning', date: '2027-02-10', time: '08:00' });
      const thisAfternoon = lesson({ id: 'this-afternoon', date: '2027-02-10', time: '13:00' });
      const afterToday = lesson({ id: 'after-today', date: '2027-02-11' });
      givenCalendar([beforeToday, thisMorning, thisAfternoon, afterToday]);

      const result = await service.create(
        dto({ startDate: '2027-02-08', endDate: '2027-02-12' }),
        testUser(),
      );

      // It is 10:00. The past stays by the instant, not by the day: this
      // morning's lesson has been held like yesterday's, and the lov does not
      // unhold it.
      expect(result.removedCalendarLessons).toBe(2);
      expect(survivors.map((row) => row.id)).toEqual(['before-today', 'this-morning']);
    });

    it('keeps the lessons a studiedag entered at 14:00 for today finds held, and takes the ones to come', async () => {
      /*
       * Asked by the school's today, this purge took the 08:00 lesson too —
       * its lektionslogg with it (ON DELETE CASCADE) and its minutes out of
       * genomförd tid, which counts a lesson once it has ended. Nothing would
       * have doubled had it stayed: publish skips a lov's days, so no publish
       * writes the morning back.
       */
      jest.setSystemTime(new Date('2027-02-10T13:00:00.000Z'));
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({
          name: 'Studiedag',
          kind: 'STAFF_DAY',
          startDate: date('2027-02-10'),
          endDate: date('2027-02-10'),
        }),
      );
      const held = lesson({ id: '08:00', date: '2027-02-10', time: '08:00' });
      const underWay = lesson({ id: '13:40', date: '2027-02-10', time: '13:40' });
      const toCome = lesson({ id: '15:00', date: '2027-02-10', time: '15:00' });
      givenCalendar([held, underWay, toCome]);

      const result = await service.create(
        dto({ name: 'Studiedag', kind: 'STAFF_DAY', startDate: '2027-02-10', endDate: '2027-02-10' }),
        testUser(),
      );

      // A lesson under way is being held, and stays with the held one.
      expect(result.removedCalendarLessons).toBe(1);
      expect(survivors.map((row) => row.id)).toEqual(['08:00', '13:40']);
    });

    it('leaves yesterday alone at 00:30, while the UTC day is still yesterday', async () => {
      /*
       * 23:30 UTC on the 10th is 00:30 on the 11th in Stockholm. A purge that
       * rounded `new Date()` down in UTC said "today is the 10th" — a day the
       * school has already taught in full — and took its lessons. Every one of
       * them started before now, so asking by instant leaves them whatever
       * the day is called where the server is.
       *
       * The window is an hour or two after local midnight, every night, which
       * is exactly when a bulk job or a tired administrator is plausible.
       */
      jest.setSystemTime(new Date('2027-02-10T23:30:00.000Z'));
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({
          startDate: date('2027-02-08'),
          endDate: date('2027-02-12'),
        }),
      );
      const yesterdayMorning = lesson({ id: 'the-10th-08:00', date: '2027-02-10', time: '08:00' });
      const yesterdayEvening = lesson({ id: 'the-10th-18:00', date: '2027-02-10', time: '18:00' });
      const stillToCome = lesson({ id: 'the-11th-08:00', date: '2027-02-11', time: '08:00' });
      givenCalendar([yesterdayMorning, yesterdayEvening, stillToCome]);

      const result = await service.create(
        dto({ startDate: '2027-02-08', endDate: '2027-02-12' }),
        testUser(),
      );

      expect(result.removedCalendarLessons).toBe(1);
      expect(survivors.map((row) => row.id)).toEqual(['the-10th-08:00', 'the-10th-18:00']);
    });

    it('removes nothing at all for a lov that is entirely behind us', async () => {
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({
          startDate: date('2026-10-26'),
          endDate: date('2026-10-30'),
        }),
      );
      givenCalendar([lesson({ id: 'höstlov', date: '2026-10-28' })]);

      const result = await service.create(
        dto({ startDate: '2026-10-26', endDate: '2026-10-30' }),
        testUser(),
      );

      expect(result.removedCalendarLessons).toBe(0);
      expect(survivors.map((row) => row.id)).toEqual(['höstlov']);
    });

    it('lets a prao for åk 9 leave every other year alone', async () => {
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({ name: 'Prao åk 9', minGradeLevel: 9, maxGradeLevel: 9 }),
      );
      const nine = lesson({ id: 'åk9', gradeLevel: 9 });
      const eight = lesson({ id: 'åk8', gradeLevel: 8 });
      const seven = lesson({ id: 'åk7', gradeLevel: 7 });
      givenCalendar([nine, eight, seven]);

      const result = await service.create(
        dto({ name: 'Prao åk 9', minGradeLevel: 9, maxGradeLevel: 9 }),
        testUser(),
      );

      expect(result.removedCalendarLessons).toBe(1);
      expect(survivors.map((row) => row.id)).toEqual(['åk8', 'åk7']);
    });

    it('covers every year inside a wider span, inclusive at both ends', async () => {
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({ minGradeLevel: 4, maxGradeLevel: 6 }),
      );
      givenCalendar([
        lesson({ id: 'åk3', gradeLevel: 3 }),
        lesson({ id: 'åk4', gradeLevel: 4 }),
        lesson({ id: 'åk5', gradeLevel: 5 }),
        lesson({ id: 'åk6', gradeLevel: 6 }),
        lesson({ id: 'åk7', gradeLevel: 7 }),
      ]);

      const result = await service.create(
        dto({ minGradeLevel: 4, maxGradeLevel: 6 }),
        testUser(),
      );

      expect(result.removedCalendarLessons).toBe(3);
      expect(survivors.map((row) => row.id)).toEqual(['åk3', 'åk7']);
    });

    it('spares a teaching group, which has no year to be inside the span', async () => {
      tx.schoolBreak.create.mockResolvedValue(
        storedBreak({ minGradeLevel: 9, maxGradeLevel: 9 }),
      );
      const spanska = lesson({ id: 'spanska', gradeLevel: null });
      givenCalendar([spanska, lesson({ id: 'åk9', gradeLevel: 9 })]);

      const result = await service.create(
        dto({ minGradeLevel: 9, maxGradeLevel: 9 }),
        testUser(),
      );

      // Deliberate, and the safe direction: a språkval lesson that should have
      // gone is visible on a lov day in the calendar the admin is already
      // looking at. One deleted by mistake looks like a lesson that was never
      // scheduled and is found by a teacher in an empty room.
      expect(result.removedCalendarLessons).toBe(1);
      expect(survivors.map((row) => row.id)).toEqual(['spanska']);
    });

    it('takes a school-wide lov across every group, year or none', async () => {
      tx.schoolBreak.create.mockResolvedValue(storedBreak());
      givenCalendar([
        lesson({ id: 'åk1', gradeLevel: 1 }),
        lesson({ id: 'åk9', gradeLevel: 9 }),
        lesson({ id: 'spanska', gradeLevel: null }),
      ]);

      const result = await service.create(dto(), testUser());

      // No span means no group filter, so the teaching group goes too — the
      // school is shut and there is nobody to teach it.
      expect(result.removedCalendarLessons).toBe(3);
      expect(survivors).toEqual([]);
    });

    it.each([
      ['a lower year and no upper one', { minGradeLevel: 7, maxGradeLevel: null }],
      ['an upper year and no lower one', { minGradeLevel: null, maxGradeLevel: 7 }],
    ])('takes a row stating only %s as the whole school, never as half a range', async (_half, span) => {
      /*
       * The table's CHECK and assertGradeSpanIsWhole keep this row from being
       * written today. The service tests the pair anyway so that a row some
       * future path writes cannot become a filter with one bound — which Prisma
       * refuses, failing the save — or one that quietly spares the years on the
       * open side. Read from the row the write hands back, because that is the
       * row that is judged.
       */
      tx.schoolBreak.create.mockResolvedValue(storedBreak(span));
      givenCalendar([
        lesson({ id: 'åk8', gradeLevel: 8 }),
        lesson({ id: 'åk3', gradeLevel: 3 }),
      ]);

      const result = await service.create(dto(), testUser());

      expect(result.removedCalendarLessons).toBe(2);
      expect(survivors).toEqual([]);
    });
  });

  describe('update', () => {
    /**
     * The row as stored, read back through the query sent for it, and its year
     * where the read of the bounds finds it by the id the row names.
     */
    const givenExisting = (overrides: Record<string, unknown> = {}) => {
      givenYear();
      tx.schoolBreak.findUnique.mockImplementation(
        byId(BREAK_ID, { ...storedBreak(), ...overrides }),
      );
      // And as one of the school's lov before the write: what it covered already is not taken again.
      tx.schoolBreak.findMany.mockResolvedValue([storedBreak(overrides)]);
    };

    it('sends only the fields the PATCH carried', async () => {
      givenExisting();
      tx.schoolBreak.update.mockResolvedValue(storedBreak({ name: 'Vinterlov' }));

      await service.update(BREAK_ID, { name: 'Vinterlov' }, testUser());

      expect(tx.schoolBreak.update).toHaveBeenCalledWith({
        where: { id: BREAK_ID },
        data: { name: 'Vinterlov' },
      });
    });

    it('measures a one-sided move against the date already on the row', async () => {
      givenExisting();

      // Nothing in this PATCH is wrong on its own; it is wrong against the
      // start it inherits, which is why the row is read first.
      await expect(
        service.update(BREAK_ID, { endDate: '2027-02-20' }, testUser()),
      ).rejects.toThrow(BadRequestException);
      expect(tx.schoolBreak.update).not.toHaveBeenCalled();
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses a move that walks the range out of its läsår', async () => {
      givenExisting();

      await expect(
        service.update(BREAK_ID, { startDate: '2026-07-01' }, testUser()),
      ).rejects.toThrow(BadRequestException);
      expect(tx.schoolBreak.update).not.toHaveBeenCalled();
    });

    it('refuses a PATCH that clears only one half of the year span', async () => {
      givenExisting({ minGradeLevel: 4, maxGradeLevel: 6 });

      await expect(
        service.update(BREAK_ID, { maxGradeLevel: null }, testUser()),
      ).rejects.toThrow(BadRequestException);
      expect(tx.schoolBreak.update).not.toHaveBeenCalled();
    });

    it('refuses a start moved past the end already on the row', async () => {
      // The mirror of the one-sided move above: only the start is sent, and it
      // is wrong against the end it inherits.
      givenExisting();

      await expect(
        service.update(BREAK_ID, { startDate: '2027-03-01' }, testUser()),
      ).rejects.toThrow(new BadRequestException('endDate must not be before startDate.'));
      expect(tx.schoolBreak.update).not.toHaveBeenCalled();
    });

    it('refuses a move that walks the end out of its läsår', async () => {
      givenExisting();

      await expect(
        service.update(BREAK_ID, { endDate: '2027-07-01' }, testUser()),
      ).rejects.toThrow(
        new BadRequestException(
          'endDate must fall inside the academic year (2026-08-17 to 2027-06-11).',
        ),
      );
      expect(tx.schoolBreak.update).not.toHaveBeenCalled();
    });

    it('refuses a PATCH that pushes the lower year past the stored upper one', async () => {
      givenExisting({ minGradeLevel: 4, maxGradeLevel: 6 });

      await expect(
        service.update(BREAK_ID, { minGradeLevel: 9 }, testUser()),
      ).rejects.toThrow(
        new BadRequestException('minGradeLevel must not be greater than maxGradeLevel.'),
      );
      expect(tx.schoolBreak.update).not.toHaveBeenCalled();
    });

    it.each([
      ['the lower year', { minGradeLevel: 5 }],
      ['the upper year', { maxGradeLevel: 5 }],
    ])('moves %s inside the stored span, keeping the other', async (_bound, patch) => {
      // The bound not sent comes from the row. Read it as absent instead and
      // åk 5-6 turns into half a span, refused, for an edit that was fine.
      givenExisting({ minGradeLevel: 4, maxGradeLevel: 6 });
      tx.schoolBreak.update.mockResolvedValue(
        storedBreak({ minGradeLevel: 4, maxGradeLevel: 6, ...patch }),
      );

      await service.update(BREAK_ID, patch, testUser());

      expect(tx.schoolBreak.update).toHaveBeenCalledWith({
        where: { id: BREAK_ID },
        data: patch,
      });
    });

    it('can widen a span back to the whole school', async () => {
      givenExisting({ minGradeLevel: 4, maxGradeLevel: 6 });
      tx.schoolBreak.update.mockResolvedValue(storedBreak());

      await service.update(
        BREAK_ID,
        { minGradeLevel: null, maxGradeLevel: null },
        testUser(),
      );

      expect(tx.schoolBreak.update).toHaveBeenCalledWith({
        where: { id: BREAK_ID },
        data: { minGradeLevel: null, maxGradeLevel: null },
      });
    });

    it.each<[string, UpdateSchoolBreakDto, Record<string, unknown>]>([
      ['the kind', { kind: 'STAFF_DAY' }, { kind: 'STAFF_DAY' }],
      ['the start', { startDate: '2027-02-23' }, { startDate: date('2027-02-23') }],
      ['the end', { endDate: '2027-02-25' }, { endDate: date('2027-02-25') }],
      [
        'a year span',
        { minGradeLevel: 7, maxGradeLevel: 9 },
        { minGradeLevel: 7, maxGradeLevel: 9 },
      ],
    ])('writes %s when that is what the PATCH names', async (_field, patch, data) => {
      // A field dropped on the way to the write answers 200 and changes
      // nothing — except that the purge then runs against the old range.
      givenExisting();
      tx.schoolBreak.update.mockResolvedValue(storedBreak());

      await service.update(BREAK_ID, patch, testUser());

      expect(tx.schoolBreak.update).toHaveBeenCalledWith({
        where: { id: BREAK_ID },
        data,
      });
    });

    it('deletes the lessons of the range the row now holds, not the one it held', async () => {
      givenExisting();
      tx.schoolBreak.update.mockResolvedValue(
        storedBreak({
          startDate: date('2027-03-01'),
          endDate: date('2027-03-05'),
        }),
      );
      const oldWeek = lesson({ id: 'old-week', date: '2027-02-23' });
      const newWeek = lesson({ id: 'new-week', date: '2027-03-03' });
      givenCalendar([oldWeek, newWeek]);

      const result = await service.update(
        BREAK_ID,
        { startDate: '2027-03-01', endDate: '2027-03-05' },
        testUser(),
      );

      // The old week's lessons were deleted when the lov was created and are
      // not coming back; a move only reaches the week it moved to.
      expect(result.removedCalendarLessons).toBe(1);
      expect(survivors.map((row) => row.id)).toEqual(['old-week']);
    });

    it('takes only the days a move adds, and carries the count back', async () => {
      givenExisting({ startDate: date('2027-02-24') });
      tx.schoolBreak.update.mockResolvedValue(storedBreak());
      givenCalendar([
        lesson({ id: 'added-day', date: '2027-02-23' }),
        lesson({ id: 'closed-before', date: '2027-02-24' }),
      ]);

      await expect(
        service.update(BREAK_ID, { startDate: '2027-02-22' }, testUser()),
      ).resolves.toEqual(
        expect.objectContaining({
          id: BREAK_ID,
          startDate: '2027-02-22',
          endDate: '2027-02-26',
          removedCalendarLessons: 1,
          removedExtraOrMovedLessons: [],
        }),
      );
      // The lesson on a day the lov had already closed was laid there after it was closed, and stays.
      expect(survivors.map((row) => row.id)).toEqual(['closed-before']);
    });

    it('takes nothing when only the name changes', async () => {
      givenExisting();
      tx.schoolBreak.update.mockResolvedValue(storedBreak({ name: 'Vinterlov' }));
      givenCalendar([lesson({ id: 'laid-after', date: '2027-02-23' })]);

      const result = await service.update(
        BREAK_ID,
        { name: 'Vinterlov' },
        testUser(),
      );

      expect(result.removedCalendarLessons).toBe(0);
      expect(survivors.map((row) => row.id)).toEqual(['laid-after']);
    });

    it('reads the break’s own year FOR SHARE, in the transaction that moves it', async () => {
      givenExisting();
      tx.schoolBreak.update.mockResolvedValue(storedBreak({ endDate: date('2027-03-05') }));
      const ranIn = transactionsOf(prisma);
      const readIn = ranIn(queryRaw);
      const updatedIn = ranIn(tx.schoolBreak.update);

      await service.update(BREAK_ID, { endDate: '2027-03-05' }, testUser());

      // The same race as create()'s, from a PATCH: the year the break belongs
      // to is the one whose next move has to wait, so that is the id locked.
      expect(readIn).toEqual([expect.stringMatching(/^withRls#\d+$/), readIn[0]]);
      expect(updatedIn).toEqual([readIn[0]]);
      expect(rawSql(queryRaw.mock.calls[0]!)).toMatch(LOCK);
      const call = queryRaw.mock.calls[yearReadAt()]!;
      expect(rawSql(call)).toMatch(YEAR_READ);
      expect(call.slice(1)).toEqual([YEAR_ID]);
      expect(queryRaw.mock.invocationCallOrder[yearReadAt()]).toBeLessThan(
        tx.schoolBreak.update.mock.invocationCallOrder[0],
      );
    });

    it('leaves an unreadable row to update()’s own 404', async () => {
      tx.schoolBreak.findUnique.mockResolvedValue(null);
      tx.schoolBreak.update.mockRejectedValue(prismaError('P2025'));

      await expect(
        service.update(BREAK_ID, { startDate: '2027-02-22' }, testUser()),
      ).rejects.toThrow(NotFoundException);
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('what a write tells and answers', () => {
    let notifyMany: jest.Mock;

    beforeEach(() => {
      notifyMany = jest.fn(async () => 1);
      service = new SchoolBreaksService(prisma as unknown as PrismaService, {
        deliver: jest.fn(),
        notifyMany,
        outboxMark: () => 0,
        outboxTruncate: jest.fn(),
        // The family's notice (school-break-notices.ts): nobody is on these lessons' rosters.
        recipientsPerLesson: jest.fn(async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => [])),
        childrenToName: jest.fn(async () => new Map()),
      } as unknown as NotificationsService);
      givenYear();
      // The mentors and the substitute notices read through SQL of their own: nothing to answer with here.
      queryRaw.mockImplementation((...call: unknown[]) =>
        Promise.resolve(LOCK.test(rawSql(call)) ? [{ mode: 'DIRECT' }] : YEAR_READ.test(rawSql(call)) ? lockingRead(YEARS, years, call) : []),
      );
      tx.school.findUnique.mockResolvedValue({ timezone: SCHOOL_TIMEZONE });
      tx.schoolBreak.findMany.mockResolvedValue([]);
      tx.schoolBreak.create.mockResolvedValue(storedBreak());
      tx.schoolBreak.findUnique.mockResolvedValue(storedBreak());
      tx.schoolBreak.update.mockResolvedValue(storedBreak({ startDate: date('2027-02-22'), endDate: date('2027-02-26') }));
    });

    const toldOfWithdrawal = () =>
      notifyMany.mock.calls.flatMap((call) => call[1] as { type: string; userIds: string[] }[]).filter((notice) => notice.type === 'LESSON_COVER_WITHDRAWN');

    it('tells the booked vikarie on a create', async () => {
      givenCalendar([lesson({ id: 'mine', substitutes: ['vik'] })]);
      await service.create(dto(), testUser());
      expect(toldOfWithdrawal()).toEqual([expect.objectContaining({ userIds: ['vik'] })]);
    });

    it('tells the booked vikarie on an update', async () => {
      tx.schoolBreak.findUnique.mockResolvedValue(storedBreak({ startDate: date('2027-02-25') }));
      givenCalendar([lesson({ id: 'mine', substitutes: ['vik'] })]);
      await service.update(BREAK_ID, { startDate: '2027-02-22' }, testUser());
      expect(toldOfWithdrawal()).toEqual([expect.objectContaining({ userIds: ['vik'] })]);
    });

    it('names the extra lessons a create takes', async () => {
      givenCalendar([lesson({ id: 'extra', added: true }), lesson({ id: 'week' })]);
      const result = await service.create(dto(), testUser());
      expect(result.removedCalendarLessons).toBe(2);
      expect(result.removedExtraOrMovedLessons).toEqual([expect.objectContaining({ kind: 'EXTRA', groupName: 'extra', date: '2027-02-23' })]);
    });

    it('gives an update and a saved calendar the same time as a create', async () => {
      givenCalendar([]);
      await service.update(BREAK_ID, { name: 'Vinterlov' }, testUser());
      await service.applyCalendar({ academicYearId: YEAR_ID, breaks: [{ name: 'Sportlov', startDate: '2027-02-22', endDate: '2027-02-26' }] }, testUser());
      expect(prisma.withRls.mock.calls.map((call) => call[2])).toEqual([{ timeoutMs: 60_000 }, { timeoutMs: 60_000 }]);
    });

    it('counts every läsår’s lov as closed already when a calendar is saved', async () => {
      const other = storedBreak({ id: 'other', academicYearId: 'another-year', startDate: date('2027-02-22'), endDate: date('2027-02-26') });
      tx.schoolBreak.findMany.mockImplementation((async (args?: { where?: { academicYearId?: string } }) =>
        [other].filter((row) => !args?.where?.academicYearId || row.academicYearId === args.where.academicYearId)) as never);
      givenCalendar([lesson({ id: 'closed-by-another-year' })]);

      const result = await service.applyCalendar({ academicYearId: YEAR_ID, breaks: [{ name: 'Sportlov', startDate: '2027-02-22', endDate: '2027-02-26' }] }, testUser());

      expect(result.removedCalendarLessons).toBe(0);
      expect(survivors).toHaveLength(1);
    });

    it('writes the notices again once the save has committed, when they could not be written in it', async () => {
      const told = jest.fn(async () => 1).mockRejectedValueOnce(new Error('canceling statement due to lock timeout'));
      service = new SchoolBreaksService(prisma as unknown as PrismaService, {
        deliver: jest.fn(),
        notifyMany: told,
        outboxMark: () => 0,
        outboxTruncate: jest.fn(),
        recipientsPerLesson: jest.fn(async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => ['pupil'])),
        childrenToName: jest.fn(async () => new Map()),
      } as unknown as NotificationsService);
      givenCalendar([lesson({ id: 'mine' })]);

      const result = await service.create(dto(), testUser());

      expect(result.notificationsFailed).toBe(false);
      expect(told).toHaveBeenCalledTimes(2);
      expect(prisma.withRls).toHaveBeenCalledTimes(2);
    });

    it('previews under the school’s publication lock, as the save it stands for', async () => {
      await service.preview({ academicYearId: YEAR_ID, breaks: [] }, testUser());
      expect(queryRaw.mock.calls.some((call) => LOCK.test(rawSql(call)))).toBe(true);
    });

    it('refuses to preview the removal of another läsår’s lov as of an unknown one', async () => {
      tx.schoolBreak.findMany.mockResolvedValue([storedBreak({ academicYearId: 'another-year' })]);
      await expect(service.preview({ academicYearId: YEAR_ID, breaks: [], removeIds: [BREAK_ID] }, testUser())).rejects.toBeInstanceOf(NotFoundException);
      expect(tx.schoolBreak.delete).not.toHaveBeenCalled();
    });

    it('bounds the waits for a lock, and answers 409 WRITE_CONFLICT when one runs out', async () => {
      const statements: string[] = [];
      tx.$executeRaw.mockImplementation((async (strings: TemplateStringsArray) => {
        statements.push(strings.join('?'));
        return 0;
      }) as never);
      givenCalendar([]);
      await service.create(dto(), testUser());
      expect(statements).toContain("SELECT set_config('lock_timeout', '5s', true)");

      tx.schoolBreak.create.mockRejectedValueOnce(new Error('canceling statement due to lock timeout'));
      const refused = await service.create(dto(), testUser()).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ConflictException);
      expect((refused as ConflictException).getResponse()).toMatchObject({ code: 'WRITE_CONFLICT' });
    });
  });

  describe('list', () => {
    it('returns the year’s breaks in calendar order, with dates as strings', async () => {
      tx.schoolBreak.findMany.mockResolvedValue([storedBreak()]);
      const user = testUser();

      await expect(service.list(YEAR_ID, user)).resolves.toEqual([
        expect.objectContaining({
          id: BREAK_ID,
          startDate: '2027-02-22',
          endDate: '2027-02-26',
        }),
      ]);

      expect(prisma.withRls).toHaveBeenCalledWith(user, expect.any(Function));
      expect(tx.schoolBreak.findMany).toHaveBeenCalledWith({
        where: { academicYearId: YEAR_ID },
        orderBy: [{ startDate: 'asc' }, { name: 'asc' }],
      });
    });
  });

  describe('remove', () => {
    it('takes the publication lock, deletes by id and takes no lesson', async () => {
      tx.schoolBreak.delete.mockResolvedValue(storedBreak());

      await expect(service.remove(BREAK_ID, testUser())).resolves.toMatchObject({ removedCalendarLessons: 0, restoredLessons: 0, notified: 0 });

      expect(tx.schoolBreak.delete).toHaveBeenCalledWith({
        where: { id: BREAK_ID },
      });
      expect(queryRaw.mock.calls.filter((call) => LOCK.test(rawSql(call)))).toHaveLength(1);
      // A lov removed takes nothing: what it opens is filled by school-break-opening.ts, never taken.
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
    });

    it('maps P2025 (unknown or cross-tenant id) to 404', async () => {
      tx.schoolBreak.delete.mockRejectedValue(prismaError('P2025'));

      await expect(service.remove(BREAK_ID, testUser())).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // A lov closes the pupils' days it covers (app.leave_school_days): a lov
  // written may bring a pending leave request within the mentor's delegation.
  describe('the leave requests a lov gives a mentor (Mentorns ledighetsbeslut)', () => {
    const TELL = 'app.leave_requests_tell_new_mentors()';
    const MENTOR = '77777777-7777-4777-8777-777777777777';
    const NOTICE = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
    const NOTICE_ROW = { notificationId: NOTICE, userId: MENTOR, email: null, meta: { leaveRequestId: 'r1', schoolDays: 2 } };
    let deliver: jest.Mock;

    beforeEach(() => {
      deliver = jest.fn();
      service = new SchoolBreaksService(prisma as unknown as PrismaService, { deliver } as unknown as NotificationsService);
      queryRaw.mockImplementation((...call: unknown[]) =>
        Promise.resolve(rawSql(call).includes(TELL) ? [NOTICE_ROW] : LOCK.test(rawSql(call)) ? [{ mode: 'DIRECT' }] : lockingRead(YEARS, years, call)),
      );
      givenYear();
      tx.schoolBreak.create.mockResolvedValue(storedBreak());
      tx.schoolBreak.findUnique.mockImplementation(byId(BREAK_ID, storedBreak()));
      tx.schoolBreak.update.mockResolvedValue(storedBreak());
    });

    const told = () => queryRaw.mock.calls.filter((call) => rawSql(call).includes(TELL));
    const toldAt = () => queryRaw.mock.invocationCallOrder[queryRaw.mock.calls.findIndex((call) => rawSql(call).includes(TELL))]!;

    it('tells the mentors after a new lov, in its transaction', async () => {
      await service.create(dto(), testUser());
      expect(told()).toHaveLength(1);
      expect(toldAt()).toBeGreaterThan(tx.schoolBreak.create.mock.invocationCallOrder[0]!);
      expect(deliver).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ schoolId: SCHOOL_ID, type: 'LEAVE_REQUESTED', recipients: [{ userId: MENTOR, notificationId: NOTICE }] }),
      );
    });

    it.each<[string, UpdateSchoolBreakDto]>([
      ['its start', { startDate: '2027-02-23' }],
      ['its end', { endDate: '2027-02-25' }],
      ['its årskurser', { minGradeLevel: 7, maxGradeLevel: 9 }],
    ])('tells them after a move of %s', async (_what, patch) => {
      await service.update(BREAK_ID, patch, testUser());
      expect(told()).toHaveLength(1);
      expect(toldAt()).toBeGreaterThan(tx.schoolBreak.update.mock.invocationCallOrder[0]!);
    });

    it('asks nothing of a rename, a new kind or a delete: none of them shortens a request', async () => {
      await service.update(BREAK_ID, { name: 'Vinterlov', kind: 'STAFF_DAY' }, testUser());
      await service.remove(BREAK_ID, testUser());
      expect(told()).toEqual([]);
      expect(deliver).not.toHaveBeenCalled();
    });
  });

  // Skolans kalender: a whole calendar in one write.
  describe('applyCalendar', () => {
    const TELL = 'app.leave_requests_tell_new_mentors()';
    const OTHER_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    let deliver: jest.Mock;

    const calendar = (
      breaks: ApplySchoolCalendarDto['breaks'],
      extra: Partial<ApplySchoolCalendarDto> = {},
    ): ApplySchoolCalendarDto => ({ academicYearId: YEAR_ID, breaks, ...extra });
    const sportlov = { name: 'Sportlov', startDate: '2027-02-22', endDate: '2027-02-26' };
    const pask = { name: 'Annandag påsk', startDate: '2027-03-29', endDate: '2027-03-29' };
    const told = () => queryRaw.mock.calls.filter((call) => rawSql(call).includes(TELL));

    beforeEach(() => {
      deliver = jest.fn();
      service = new SchoolBreaksService(prisma as unknown as PrismaService, {
        deliver,
        // The notice of the save (school-break-notices.ts): nobody is on these lessons' rosters.
        recipientsPerLesson: jest.fn(async (_tx: unknown, scopes: readonly unknown[]) => scopes.map(() => [])),
      } as unknown as NotificationsService);
      queryRaw.mockImplementation((...call: unknown[]) =>
        Promise.resolve(
          rawSql(call).includes(TELL) || LESSON_LOCK.test(rawSql(call)) ? [] : LOCK.test(rawSql(call)) ? [{ mode: 'DIRECT' }] : lockingRead(YEARS, years, call),
        ),
      );
      givenYear();
      tx.schoolBreak.findMany.mockResolvedValue([]);
      let made = 0;
      tx.schoolBreak.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...storedBreak(), id: `0000000${++made}-0000-4000-8000-000000000000`, ...data }),
      );
    });

    it('makes every row in one transaction, reads the year once FOR SHARE, and tells the mentors once', async () => {
      const result = await service.applyCalendar(calendar([sportlov, pask]), testUser());

      expect(prisma.withRls).toHaveBeenCalledTimes(1);
      expect(queryRaw.mock.calls.filter((call) => YEAR_READ.test(rawSql(call)))).toHaveLength(1);
      expect(tx.schoolBreak.create).toHaveBeenCalledTimes(2);
      expect(tx.schoolBreak.create.mock.calls.map(([arg]) => arg.data.name)).toEqual(['Sportlov', 'Annandag påsk']);
      expect(tx.schoolBreak.create.mock.calls[0]![0].data).toMatchObject({ kind: 'HOLIDAY', minGradeLevel: null, maxGradeLevel: null });
      expect(result).toMatchObject({ dryRun: false, created: 2, updated: 0, unchanged: 0, removedCalendarLessons: 0 });
      expect(result.items.map((item) => item.action)).toEqual(['CREATED', 'CREATED']);
      expect(told()).toHaveLength(1);
    });

    it('refuses all rows, naming the one, when a row lies outside its läsår, and writes none', async () => {
      await expect(
        service.applyCalendar(calendar([sportlov, { name: 'Sommarlov', startDate: '2027-06-07', endDate: '2027-06-18' }]), testUser()),
      ).rejects.toThrow(/breaks\[1\]: endDate must fall inside the academic year/);
      expect(tx.schoolBreak.create).not.toHaveBeenCalled();
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
    });

    it('keeps the code and the params of what one row was refused for, and names the lov for the page', async () => {
      const refused = async (rows: ApplySchoolCalendarDto['breaks']) =>
        (await service.applyCalendar(calendar(rows), testUser()).catch((error: unknown) => error) as BadRequestException).getResponse();

      expect(await refused([sportlov, { name: 'Sommarlov', startDate: '2027-06-07', endDate: '2027-06-18' }])).toEqual({
        message: 'breaks[1]: endDate must fall inside the academic year (2026-08-17 to 2027-06-11).',
        code: 'DATE_OUTSIDE_ACADEMIC_YEAR',
        params: { field: 'endDate', start: '2026-08-17', end: '2027-06-11', breakName: 'Sommarlov' },
      });
      expect(await refused([{ name: 'Bakvänd', startDate: '2027-03-05', endDate: '2027-03-01' }])).toEqual({
        message: 'breaks[0]: endDate must not be before startDate.',
        code: 'DATE_RANGE_ORDER',
        params: { breakName: 'Bakvänd' },
      });
      expect(tx.schoolBreak.create).not.toHaveBeenCalled();
    });

    it('refuses a half-stated span before it reads anything', async () => {
      await expect(
        service.applyCalendar(calendar([{ ...sportlov, minGradeLevel: 7 }]), testUser()),
      ).rejects.toThrow(/both minGradeLevel and maxGradeLevel/);
      expect(prisma.withRls).not.toHaveBeenCalled();
    });

    it('writes a row that is already there again as nothing, and two equal rows of the list as one', async () => {
      tx.schoolBreak.findMany.mockResolvedValue([storedBreak({ id: OTHER_ID, name: 'sportlov ' })]);

      const result = await service.applyCalendar(calendar([sportlov, pask, { ...pask, name: 'ANNANDAG PÅSK' }]), testUser());

      expect(tx.schoolBreak.create).toHaveBeenCalledTimes(1);
      expect(result.items).toEqual([
        { index: 0, id: OTHER_ID, action: 'UNCHANGED', removedCalendarLessons: 0 },
        expect.objectContaining({ index: 1, action: 'CREATED' }),
        expect.objectContaining({ index: 2, action: 'UNCHANGED', id: result.items[1]!.id }),
      ]);
      expect(result).toMatchObject({ created: 1, updated: 0, unchanged: 2 });
    });

    it('tells nobody and takes no lesson when every row is already there', async () => {
      tx.schoolBreak.findMany.mockResolvedValue([storedBreak({ name: 'Sportlov' })]);
      const result = await service.applyCalendar(calendar([sportlov]), testUser());
      expect(result).toMatchObject({ created: 0, unchanged: 1, removedCalendarLessons: 0 });
      expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
      expect(told()).toEqual([]);
    });

    it('moves a lov of the year by its id, and refuses a lov that is not the year\'s as an unknown one', async () => {
      tx.schoolBreak.findMany.mockResolvedValue([storedBreak()]);
      tx.schoolBreak.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...storedBreak(), ...data }),
      );

      const moved = await service.applyCalendar(
        calendar([{ id: BREAK_ID, name: 'Sportlov', startDate: '2027-03-01', endDate: '2027-03-05' }]),
        testUser(),
      );
      expect(tx.schoolBreak.update).toHaveBeenCalledWith({
        where: { id: BREAK_ID },
        data: expect.objectContaining({ startDate: date('2027-03-01'), endDate: date('2027-03-05') }),
      });
      expect(moved).toMatchObject({ created: 0, updated: 1 });
      expect(told()).toHaveLength(1);

      await expect(
        service.applyCalendar(calendar([{ id: OTHER_ID, ...sportlov }]), testUser()),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('takes the lessons a single write takes, by the same protection rule, and counts them per row and in all', async () => {
      givenCalendar([
        lesson({ id: 'in-sport', date: '2027-02-23' }),
        lesson({ id: 'in-sport-2', date: '2027-02-24' }),
        lesson({ id: 'begun', date: '2027-02-10', time: '08:00' }),
        lesson({ id: 'attended', date: '2027-02-24', hasAttendance: true }),
        lesson({ id: 'in-pask', date: '2027-03-29' }),
        lesson({ id: 'elsewhere', date: '2027-03-30' }),
      ]);

      const result = await service.applyCalendar(calendar([sportlov, pask]), testUser());

      expect(result.items.map((item) => item.removedCalendarLessons)).toEqual([2, 1]);
      expect(result.removedCalendarLessons).toBe(3);
    });

    describe('with dryRun', () => {
      it('writes nothing and tells nobody, and counts the lessons the rows would take, once each', async () => {
        const lesson = (day: string, gradeLevel: number | null) => ({ date: date(day), studentGroup: { gradeLevel } });
        // What the one question answers: the lessons some row takes, each once.
        tx.calendarLesson.findMany.mockResolvedValue([
          lesson('2027-02-22', 7),
          lesson('2027-02-23', 7),
          lesson('2027-02-24', 9),
          lesson('2027-02-26', 7),
        ]);

        const result = await service.applyCalendar(
          calendar([sportlov, { name: 'Vecka 8', startDate: '2027-02-23', endDate: '2027-02-24' }], { dryRun: true }),
          testUser(),
        );

        expect(tx.schoolBreak.create).not.toHaveBeenCalled();
        expect(tx.schoolBreak.update).not.toHaveBeenCalled();
        expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
        expect(told()).toEqual([]);
        // One statement, not one per row: each is a NOT EXISTS over the attendance register.
        expect(tx.calendarLesson.findMany).toHaveBeenCalledTimes(1);
        expect(tx.calendarLesson.count).not.toHaveBeenCalled();
        expect(result).toMatchObject({ dryRun: true, created: 2, removedCalendarLessons: 4 });
        // Each row's own count, and the sum a lesson on two rows counted once.
        expect(result.items.map((item) => [item.id, item.removedCalendarLessons])).toEqual([[null, 4], [null, 2]]);
      });

      it('counts a row for some årskurser by the årskurs of the lesson\'s group, and a group with none is not taken by it', async () => {
        const lesson = (day: string, gradeLevel: number | null) => ({ date: date(day), studentGroup: { gradeLevel } });
        tx.calendarLesson.findMany.mockResolvedValue([lesson('2027-02-22', 7), lesson('2027-02-22', 9), lesson('2027-02-22', null)]);
        const result = await service.applyCalendar(calendar([{ ...sportlov, minGradeLevel: 7, maxGradeLevel: 8 }], { dryRun: true }), testUser());
        expect(result.items[0]!.removedCalendarLessons).toBe(1);
      });

      it('asks the database the question the write asks: one reading, the protection rule once, not a copy per row', async () => {
        tx.calendarLesson.findMany.mockResolvedValue([]);
        const rows = [sportlov, { ...pask, minGradeLevel: 7, maxGradeLevel: 9 }, { name: 'Vecka 8', startDate: '2027-02-23', endDate: '2027-02-24' }];
        await service.applyCalendar(calendar(rows, { dryRun: true }), testUser());
        await service.applyCalendar(calendar(rows), testUser());
        const [asked, written] = tx.calendarLesson.findMany.mock.calls.map(([arg]) => arg.where as Record<string, unknown>);
        expect(written).toEqual(asked);
        expect(asked).toMatchObject({ status: 'SCHEDULED', startsAt: { gt: NOW }, attendanceRecords: { none: {} } });
        // And only once: a copy of it under every row is a NOT EXISTS over the register per row.
        expect(JSON.stringify(asked).match(/attendanceRecords/g)).toHaveLength(1);
        // One arm per årskurs span (whole school; 7 to 9), the rows with the same span sharing it.
        expect((asked!['OR'] as unknown[]).length).toBe(2);
        // A dry run takes no lock and waits for nobody; the write holds it before it reads.
        expect(queryRaw.mock.calls.filter((call) => LOCK.test(rawSql(call)))).toHaveLength(1);
      });

      it('answers a year the caller cannot see as the write does, with the same refusal and no count of lessons (g498 L-6)', async () => {
        // No year stored: what RLS shows for a year of another school, or for none. The write is refused by the foreign key; the dry run must not say 200 and a count.
        years = [];
        tx.academicYear.findUnique.mockResolvedValue(null);
        tx.schoolBreak.create.mockRejectedValue(prismaError('P2003'));
        const written = await service.applyCalendar(calendar([sportlov]), testUser()).catch((error: unknown) => error);
        const dry = await service.applyCalendar(calendar([sportlov], { dryRun: true }), testUser()).catch((error: unknown) => error);
        expect(written).toBeInstanceOf(ConflictException);
        expect(dry).toBeInstanceOf(ConflictException);
        expect((dry as ConflictException).message).toBe((written as ConflictException).message);
        expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
        // It says nothing more than the write does: the year is not named as outside, nor as missing.
        expect(dry).not.toBeInstanceOf(BadRequestException);
      });

      it('counts a year the caller can see but not lock (a teacher reads it, and FOR SHARE gives no row): the count is a read, not a promise that the write will go (g498 L-6)', async () => {
        years = [];
        tx.academicYear.findUnique.mockResolvedValue({ id: YEAR_ID });
        tx.calendarLesson.findMany.mockResolvedValue([]);
        const result = await service.applyCalendar(calendar([sportlov], { dryRun: true }), testUser());
        expect(result).toMatchObject({ dryRun: true, created: 1 });
        expect(tx.academicYear.findUnique).toHaveBeenCalledWith({ where: { id: YEAR_ID }, select: { id: true } });
      });

      it('reads the year the caller cannot lock once, however many new rows it counts (g498 L-6)', async () => {
        years = [];
        tx.academicYear.findUnique.mockResolvedValue({ id: YEAR_ID });
        tx.calendarLesson.findMany.mockResolvedValue([]);
        const result = await service.applyCalendar(calendar([sportlov, pask], { dryRun: true }), testUser());
        expect(result).toMatchObject({ dryRun: true, created: 2 });
        expect(tx.academicYear.findUnique).toHaveBeenCalledTimes(1);
      });

      it('counts nothing for rows that are already there', async () => {
        tx.schoolBreak.findMany.mockResolvedValue([storedBreak({ name: 'Sportlov' })]);
        const result = await service.applyCalendar(calendar([sportlov], { dryRun: true }), testUser());
        expect(tx.calendarLesson.findMany).not.toHaveBeenCalled();
        expect(result).toMatchObject({ dryRun: true, created: 0, unchanged: 1, removedCalendarLessons: 0 });
      });
    });
  });
});
