import type { PrismaService } from '../database/prisma.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import { LessonSplitService } from './lesson-split.service';
import type { MasterLessonsService } from './master-lessons.service';

/*
 * E6-2: what a cut and a merge leave behind: which lesson holds which weeks, which row hangs on which lesson, what the change log says, and what is refused under the lock.
 * probe-dela-lektion.ts asks the same of a real database. Here a small school in memory answers, so that the unit suite asks it too. The refusals before any write, and
 * the stamp on the moved rows, are in lesson-split.service.spec.ts.
 *
 * The school does what the database does where the service relies on it: a row can be moved only while it is held (FOR UPDATE), a row whose lesson is deleted is let go
 * (SET NULL), a column that a new lesson is not given has its default, and an exemption ends when the dates change unless the transaction keeps it.
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const YEAR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER_YEAR = 'bbbbbbbb-bbbb-4bbb-8bbb-cccccccccccc';
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';
const user = testUser();

interface Lesson {
  id: string;
  schoolId: string;
  academicYearId: string;
  subjectId: string;
  studentGroupId: string;
  teacherId: string | null;
  coTeacherId: string | null;
  roomId: string | null;
  dayOfWeek: number;
  startTime: Date;
  endTime: Date;
  isLocked: boolean;
  isParked: boolean;
  isGenerated: boolean;
  fromPlacement: boolean;
  exemptFrom: string[];
  splitOfId: string | null;
  recurrence: string;
  startDate: Date | null;
  endDate: Date | null;
  extraGroups: Array<{ studentGroupId: string }>;
  participants: Array<{ studentId: string }>;
}

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const dayOf = (value: Date | null): string | null => value?.toISOString().slice(0, 10) ?? null;
const clock = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);

/** What the table gives a lesson that is created without the column. */
const DEFAULTS = {
  teacherId: null,
  coTeacherId: null,
  roomId: null,
  isLocked: false,
  isParked: false,
  isGenerated: false,
  fromPlacement: false,
  exemptFrom: [] as string[],
  splitOfId: null,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  extraGroups: [],
  participants: [],
};

/** A lesson on Wednesdays 10:00 to 11:00. `startDate` and `endDate` are days. */
const lesson = (id: string, { startDate, endDate, ...over }: Partial<Omit<Lesson, 'startDate' | 'endDate'>> & { startDate?: string; endDate?: string } = {}): Lesson => ({
  ...DEFAULTS,
  id,
  schoolId: SCHOOL,
  academicYearId: YEAR,
  subjectId: 'subject',
  studentGroupId: 'class-7a',
  dayOfWeek: 3,
  startTime: clock('10:00'),
  endTime: clock('11:00'),
  startDate: startDate ? day(startDate) : null,
  endDate: endDate ? day(endDate) : null,
  ...over,
});

const same = (value: unknown, wanted: unknown): boolean => (value instanceof Date && wanted instanceof Date ? value.getTime() === wanted.getTime() : value === wanted);

/** Whether a row answers a Prisma `where` of equalities, `not`, `lte` and `gte`. */
const answers = (row: object, where: Record<string, unknown>): boolean =>
  Object.entries(where).every(([column, wanted]) => {
    const value = (row as Record<string, unknown>)[column];
    if (wanted === null || typeof wanted !== 'object' || wanted instanceof Date) return same(value, wanted);
    return Object.entries(wanted).every(([operator, limit]) => {
      if (operator === 'not') return !same(value, limit);
      if (operator === 'lte') return (value as Date) <= (limit as Date);
      if (operator === 'gte') return (value as Date) >= (limit as Date);
      throw new Error(`the school does not know ${column}.${operator}`);
    });
  });

/** The columns a read names, and no other: a nested `{ select }` is read the same way, in a row and in each row of a list. */
const selected = (row: object, select: Record<string, unknown>): object =>
  Object.fromEntries(
    Object.entries(row)
      .filter(([column]) => select[column])
      .map(([column, value]) => {
        const inner = (select[column] as { select?: Record<string, unknown> }).select;
        return [column, inner === undefined ? value : Array.isArray(value) ? value.map((entry) => selected(entry, inner)) : selected(value as object, inner)];
      }),
  );

/** The days a statement on a lesson's rows may name after the lesson: any other condition makes it a statement the school does not know. */
/** The day that governs a row (moved-from.ts, PART_DAY), as the statements spell it. */
const PART = String.raw`\(CASE WHEN c\."movedFromDate" >= \(SELECT app\.school_today\(\)\) THEN c\."movedFromDate" ELSE c\."date" END\)`;
const DAYS = String.raw`( AND ${PART} >= \?::date)?( AND ${PART} <= \?::date)?`;
const HOLDS_ROWS = new RegExp(String.raw`^SELECT c\."id" FROM "CalendarLessons" c WHERE c\."masterLessonId" = \?::uuid${DAYS} ORDER BY c\."id" FOR UPDATE OF c$`);
const MOVES_ROWS = new RegExp(String.raw`^UPDATE "CalendarLessons" c SET "masterLessonId" = \?::uuid, "updatedAt" = \?::timestamptz WHERE c\."masterLessonId" = \?::uuid${DAYS}$`);

/** A raw statement's text with ? for each value, and its values, whether it was sent as a tagged template or as a Prisma.sql object. */
const statementOf = ([query, ...rest]: unknown[]): { text: string; values: readonly unknown[] } => {
  const sql = query as { strings: readonly string[]; values: readonly unknown[] };
  const [strings, values] = Array.isArray(query) ? [query as readonly string[], rest] : [sql.strings, sql.values];
  return { text: strings.join('?').replace(/\s+/g, ' ').trim(), values };
};

class School {
  lessons = new Map<string, Lesson>();
  rows: Array<{ id: string; lesson: string | null; date: string }> = [];
  breaks: Array<{ academicYearId: string; startDate: Date; endDate: Date; minGradeLevel: number | null; maxGradeLevel: number | null }> = [];
  log: Array<Record<string, unknown>> = [];
  mode: 'DIRECT' | 'DRAFT' = 'DIRECT';
  /** What pg_try_advisory_xact_lock_shared answers: false while a publication of the läsår holds the lock. */
  yearLock: boolean | null = true;
  /** What somebody else has time to do before the lessons' rows are held. */
  beforeHeld: () => void = () => undefined;
  /** What was locked and written, in order. */
  steps: string[] = [];
  private readonly held = new Set<string>();
  private exemptionsKept = false;

  constructor(tx: TxMock) {
    tx.masterLesson.findUnique.mockImplementation(async ({ where, select }) => this.seen(where.id, select));
    tx.masterLesson.findUniqueOrThrow.mockImplementation(async ({ where, select }) => this.seen(where.id, select) ?? Promise.reject(new Error(`no lesson ${where.id}`)));
    tx.masterLesson.findMany.mockImplementation(async ({ where, orderBy, select }) => {
      const found = [...this.lessons.values()].filter((row) => answers(row, where));
      if (orderBy?.id === 'asc') found.sort((a, b) => (a.id < b.id ? -1 : 1));
      return found.map((row) => this.seen(row.id, select));
    });
    tx.masterLesson.create.mockImplementation(async ({ data, select }) => {
      const id = `new-${this.lessons.size + 1}`;
      this.steps.push(`create ${id}`);
      this.lessons.set(id, { ...DEFAULTS, ...data, id, extraGroups: data.extraGroups?.create ?? [], participants: data.participants?.create ?? [] });
      return this.seen(id, select);
    });
    tx.masterLesson.update.mockImplementation(async ({ where, data, select }) => {
      this.steps.push(`update ${where.id}`);
      const before = this.lessons.get(where.id)!;
      // The trigger MasterLessons_exemption_ends, for the only columns that are changed here.
      const moved = ['startDate', 'endDate'].some((column) => column in data && !same(data[column], before[column as keyof Lesson]));
      this.lessons.set(where.id, { ...before, ...data, ...(moved && !this.exemptionsKept ? { exemptFrom: [] } : {}) });
      return this.seen(where.id, select);
    });
    // The halves of a lesson that goes name the one that stays (E6-2b): a where of equalities and `not`, and a data of columns.
    tx.masterLesson.updateMany.mockImplementation(async ({ where, data }) => {
      this.steps.push(`update where ${JSON.stringify(where)}`);
      const found = [...this.lessons.values()].filter((row) => answers(row, where));
      for (const row of found) this.lessons.set(row.id, { ...row, ...data });
      return { count: found.length };
    });
    tx.masterLesson.delete.mockImplementation(async ({ where }) => {
      this.steps.push(`delete ${where.id}`);
      this.lessons.delete(where.id);
      for (const row of this.rows) if (row.lesson === where.id) row.lesson = null;
    });
    tx.schoolBreak.findMany.mockImplementation(async ({ where, select }) => this.breaks.filter((entry) => answers(entry, where)).map((entry) => selected(entry, select)));
    tx.scheduleChangeLog.create.mockImplementation(async ({ data }) => {
      this.log.push(data);
    });
    tx.$queryRaw.mockImplementation(async (...args: unknown[]) => this.ask(statementOf(args)));
    tx.$executeRaw.mockImplementation(async (...args: unknown[]) => this.execute(statementOf(args)));
  }

  /** The lesson as a read gives it, with its läsår and its class's årskurs, and only the columns the read names; the service cannot change the table through it. */
  private seen(id: string, select?: Record<string, unknown>): object | null {
    const found = this.lessons.get(id);
    if (!found) return null;
    const row = { ...structuredClone(found), academicYear: { startDate: day('2026-08-17'), endDate: day('2027-06-11') }, studentGroup: { gradeLevel: 7 } };
    return select ? selected(row, select) : row;
  }

  /** The rows a statement on a lesson's rows is about: those of the lesson, in the days it names. */
  private rowsOf(text: string, [from, ...days]: readonly unknown[]): School['rows'] {
    const bounds = [...days] as string[];
    const first = text.includes('c."date" END) >= ?') ? bounds.shift()! : '0000';
    const last = text.includes('c."date" END) <= ?') ? bounds.shift()! : '9999';
    return this.rows.filter((row) => row.lesson === from && row.date >= first && row.date <= last);
  }

  /** A read the school does not have is of something it does not have, and finds nothing. */
  private ask({ text, values }: { text: string; values: readonly unknown[] }): unknown[] {
    if (text.includes('app.enter_grundschema_write(')) {
      this.steps.push(`mode of ${values.join()}`);
      return [{ mode: this.mode }];
    }
    if (text.includes('pg_try_advisory_xact_lock_shared(hashtextextended(') && text.includes("'publication-year:'")) {
      this.steps.push(`beside the publication of ${values.join()}`);
      return [{ got: this.yearLock }];
    }
    if (/^SELECT "id" FROM "MasterLessons" WHERE "id" = .* FOR NO KEY UPDATE$/.test(text)) {
      const ids = values.flat() as string[];
      this.beforeHeld();
      this.steps.push(`lessons ${ids.join()}`);
      return ids.filter((id) => this.lessons.has(id)).map((id) => ({ id }));
    }
    if (HOLDS_ROWS.test(text)) {
      for (const row of this.rowsOf(text, values)) this.held.add(row.id);
    }
    return [];
  }

  /** A write the school does not know would change something nobody here looks at. */
  private execute({ text, values }: { text: string; values: readonly unknown[] }): number {
    if (text.includes('app.lock_years_for_grundschema_edit(')) {
      this.steps.push(`year ${values.join()}`);
      return 0;
    }
    if (text.includes("set_config('app.keep_exemptions', 'on', true)")) {
      this.exemptionsKept = true;
      return 0;
    }
    if (MOVES_ROWS.test(text)) {
      const [to, , ...where] = values;
      const moving = this.rowsOf(text, where);
      for (const row of moving) {
        if (!this.held.has(row.id)) throw new Error(`row ${row.id} is moved and not held`);
        row.lesson = to as string;
      }
      return moving.length;
    }
    throw new Error(`the school does not know: ${text}`);
  }

  add(...lessons: Lesson[]): void {
    for (const entry of lessons) this.lessons.set(entry.id, entry);
  }

  /** Lays a row of a lesson on each day; the row's id is its day. */
  lay(lessonId: string, ...dates: string[]): void {
    this.rows.push(...dates.map((date) => ({ id: `${lessonId}/${date}`, lesson: lessonId, date })));
  }

  /** The days that have a row on the lesson, in order. */
  daysOn(lessonId: string | null): string[] {
    return this.rows.filter((row) => row.lesson === lessonId).map((row) => row.date).sort();
  }

  /** A lesson's first and last day. */
  weeksOf(lessonId: string): [string | null, string | null] {
    const found = this.lessons.get(lessonId)!;
    return [dayOf(found.startDate), dayOf(found.endDate)];
  }

  /** Everything that a refusal has to leave as it was. */
  everything(): unknown {
    return structuredClone({ lessons: [...this.lessons], rows: this.rows, log: this.log });
  }
}

describe('LessonSplitService: what a cut and a merge leave behind', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let realtime: { notifyMasterTimetableChanged: jest.Mock };
  let service: LessonSplitService;
  const updateIn = jest.fn();
  let school: School;

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    realtime = { notifyMasterTimetableChanged: jest.fn() };
    service = new LessonSplitService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, { updateIn } as unknown as MasterLessonsService);
    school = new School(tx);
  });

  /** What is done after the commit is done on a later turn. */
  const afterCommit = async () => {
    for (let turn = 0; turn < 3; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
  };

  /** The change is refused with the code, and the school is as it was. */
  const refused = async (change: () => Promise<unknown>, status: number, code?: string) => {
    const before = school.everything();
    await expect(change()).rejects.toMatchObject({ status, ...(code ? { response: expect.objectContaining({ code }) } : {}) });
    expect(school.everything()).toEqual(before);
    await afterCommit();
    expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
  };

  /** A lesson with nothing at its default. */
  const full = (id: string, over: Parameters<typeof lesson>[1] = {}) =>
    lesson(id, {
      teacherId: 'teacher',
      coTeacherId: 'second-teacher',
      roomId: 'room',
      isLocked: true,
      isGenerated: true,
      exemptFrom: ['FRAME', 'LUNCH'],
      recurrence: 'ODD_WEEKS',
      extraGroups: [{ studentGroupId: 'class-7b' }, { studentGroupId: 'class-7c' }],
      participants: [{ studentId: 'pupil-1' }, { studentId: 'pupil-2' }],
      ...over,
    });

  describe('a cut', () => {
    it('keeps the lesson before the Monday, and from it there is a copy with everything the lesson had', async () => {
      school.add(full(A));
      const result = await service.split(A, { from: '2026-11-02' }, user);

      expect(school.lessons.size).toBe(2);
      const copy = school.lessons.get(result.middle.id)!;
      // The copy names the lesson it was cut from (E6-2b), and the lesson is no half of anything.
      // Neither half is Generera's any more (g684 F3): the engine plans no windows, and a half it replaced would come back for the whole year beside the other.
      expect(copy).toEqual({ ...full(result.middle.id), startDate: day('2026-11-02'), splitOfId: A, isGenerated: false });
      // The lesson is as it was, up to the day before: its exemption too.
      expect(school.lessons.get(A)).toEqual({ ...full(A), endDate: day('2026-11-01'), isGenerated: false });
      expect(result).toMatchObject({
        before: { id: A, startDate: null, endDate: '2026-11-01' },
        middle: { startDate: '2026-11-02', endDate: null, exemptFrom: ['FRAME', 'LUNCH'], extraGroupIds: ['class-7b', 'class-7c'], studentIds: ['pupil-1', 'pupil-2'] },
        after: null,
      });
      expect(result.middle.id).not.toBe(A);
    });

    it('moves the rows from the Monday, and that day\'s too, whatever weekday they are on, and leaves another lesson\'s rows', async () => {
      school.add(lesson(A), lesson(B, { studentGroupId: 'class-8a' }));
      school.lay(A, '2026-10-28', '2026-11-01', '2026-11-02', '2026-11-04', '2027-05-05');
      school.lay(B, '2026-11-04');
      const { middle, movedRows } = await service.split(A, { from: '2026-11-02' }, user);
      expect(school.daysOn(A)).toEqual(['2026-10-28', '2026-11-01']);
      expect(school.daysOn(middle.id)).toEqual(['2026-11-02', '2026-11-04', '2027-05-05']);
      expect(school.daysOn(B)).toEqual(['2026-11-04']);
      expect(movedRows).toEqual({ middle: 3, after: 0 });
    });

    it('with a period cuts in three at the ends of its weeks, each row goes by its own date, and the last part keeps the lesson\'s own end', async () => {
      school.add(full(A, { recurrence: 'ALL_WEEKS', startDate: '2026-09-09', endDate: '2026-12-16' }));
      school.lay(A, '2026-10-28', '2026-11-01', '2026-11-02', '2026-11-11', '2026-11-15', '2026-11-16', '2026-12-16');
      // The period is whole weeks: to the Sunday of the week it ends in.
      const { before, middle, after, movedRows } = await service.split(A, { from: '2026-11-02', to: '2026-11-11' }, user);
      expect([before, middle, after].map((part) => [part!.startDate, part!.endDate])).toEqual([
        ['2026-09-09', '2026-11-01'],
        ['2026-11-02', '2026-11-15'],
        ['2026-11-16', '2026-12-16'],
      ]);
      expect([A, middle.id, after!.id].map((id) => school.weeksOf(id))).toEqual([
        ['2026-09-09', '2026-11-01'],
        ['2026-11-02', '2026-11-15'],
        ['2026-11-16', '2026-12-16'],
      ]);
      expect(school.daysOn(A)).toEqual(['2026-10-28', '2026-11-01']);
      expect(school.daysOn(middle.id)).toEqual(['2026-11-02', '2026-11-11', '2026-11-15']);
      expect(school.daysOn(after!.id)).toEqual(['2026-11-16', '2026-12-16']);
      expect(movedRows).toEqual({ middle: 3, after: 2 });
      expect(new Set([A, middle.id, after!.id]).size).toBe(3);
      expect(school.lessons.get(after!.id)).toMatchObject({ teacherId: 'teacher', exemptFrom: ['FRAME', 'LUNCH'], participants: [{ studentId: 'pupil-1' }, { studentId: 'pupil-2' }] });
      // Both new halves name the lesson that was cut, and not each other (E6-2b): the band is one step to a lesson a publication may have, however the weeks were laid out.
      expect([A, middle.id, after!.id].map((id) => school.lessons.get(id)!.splitOfId)).toEqual([null, A, A]);
    });

    describe('in Utkast', () => {
      beforeEach(() => {
        school.mode = 'DRAFT';
      });

      it('writes the lessons and moves no row: the publication that carries the draft moves them by the band', async () => {
        school.add(full(A, { recurrence: 'ALL_WEEKS', startDate: '2026-09-09', endDate: '2026-12-16' }));
        school.lay(A, '2026-10-28', '2026-11-02', '2026-11-11', '2026-11-16', '2026-12-16');
        const { before, middle, after, movedRows } = await service.split(A, { from: '2026-11-02', to: '2026-11-11' }, user);
        expect([before, middle, after].map((part) => [part!.startDate, part!.endDate])).toEqual([
          ['2026-09-09', '2026-11-01'],
          ['2026-11-02', '2026-11-15'],
          ['2026-11-16', '2026-12-16'],
        ]);
        expect(school.daysOn(A)).toEqual(['2026-10-28', '2026-11-02', '2026-11-11', '2026-11-16', '2026-12-16']);
        expect(school.daysOn(middle.id)).toEqual([]);
        expect(movedRows).toEqual({ middle: 0, after: 0 });
        expect([A, middle.id, after!.id].map((id) => school.lessons.get(id)!.splitOfId)).toEqual([null, A, A]);
      });

      it('names the half it is cut from when it is itself a half that nothing has published: a chain, one step at a time', async () => {
        school.add(full(A, { recurrence: 'ALL_WEEKS', startDate: '2026-09-09', endDate: '2026-11-01' }), full(B, { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: '2026-12-16', splitOfId: A }));
        const { middle } = await service.split(B, { from: '2026-11-16' }, user);
        expect(school.lessons.get(middle.id)!.splitOfId).toBe(B);
        expect(school.lessons.get(B)!.splitOfId).toBe(A);
      });
    });

    it('is of the lesson itself when nothing stands before: its first day stays, and only the rows after the period leave it', async () => {
      school.add(full(A, { recurrence: 'ALL_WEEKS', startDate: '2026-11-04' }));
      // The first row is from weeks the lesson once had: it has no other lesson to go to.
      school.lay(A, '2026-10-28', '2026-11-04', '2026-11-08', '2026-11-09', '2026-11-18');
      const { before, middle, after, movedRows } = await service.split(A, { from: '2026-11-02', to: '2026-11-04' }, user);
      expect(before).toBeNull();
      expect(middle).toMatchObject({ id: A, startDate: '2026-11-04', endDate: '2026-11-08', exemptFrom: ['FRAME', 'LUNCH'] });
      expect(after).toMatchObject({ startDate: '2026-11-09', endDate: null });
      expect(school.lessons.size).toBe(2);
      expect(school.weeksOf(A)).toEqual(['2026-11-04', '2026-11-08']);
      expect(school.daysOn(A)).toEqual(['2026-10-28', '2026-11-04', '2026-11-08']);
      expect(school.daysOn(after!.id)).toEqual(['2026-11-09', '2026-11-18']);
      expect(movedRows).toEqual({ middle: 0, after: 2 });
    });

    it('from the läsår\'s first Monday leaves a lesson without a first day without one, and its end is the period\'s', async () => {
      school.add(lesson(A));
      const { before, middle, after } = await service.split(A, { from: '2026-08-17', to: '2026-08-21' }, user);
      expect([before, middle.id, after!.startDate]).toEqual([null, A, '2026-08-24']);
      expect(school.weeksOf(A)).toEqual([null, '2026-08-23']);
    });

    it('with a period that reaches the lesson\'s last week makes no third part: the middle keeps the open end, and every row from the Monday', async () => {
      school.add(lesson(A));
      // The last row is later than the läsår, from when it was longer.
      school.lay(A, '2026-10-28', '2026-11-04', '2027-07-07');
      const { middle, after, movedRows } = await service.split(A, { from: '2026-11-02', to: '2027-06-30' }, user);
      expect([middle.startDate, middle.endDate, after]).toEqual(['2026-11-02', null, null]);
      expect(school.lessons.size).toBe(2);
      expect(school.daysOn(middle.id)).toEqual(['2026-11-04', '2027-07-07']);
      expect(movedRows).toEqual({ middle: 2, after: 0 });
    });

    it('is in the change log as what it was: the new parts are made, the lesson is changed from what it was to what it is, by the one who did it', async () => {
      school.add(lesson(A, { startDate: '2026-09-09' }));
      const { middle, after } = await service.split(A, { from: '2026-11-02', to: '2026-11-11' }, user);
      const by = { schoolId: SCHOOL, academicYearId: YEAR, actorId: user.userId };
      expect(school.log).toHaveLength(3);
      expect(school.log).toEqual(
        expect.arrayContaining([
          { ...by, masterLessonId: middle.id, action: 'CREATE', before: undefined, after: expect.objectContaining({ id: middle.id, startDate: '2026-11-02', endDate: '2026-11-15' }) },
          {
            ...by,
            masterLessonId: A,
            action: 'UPDATE',
            before: expect.objectContaining({ id: A, startDate: '2026-09-09', endDate: null }),
            after: expect.objectContaining({ id: A, startDate: '2026-09-09', endDate: '2026-11-01' }),
          },
          { ...by, masterLessonId: after!.id, action: 'CREATE', before: undefined, after: expect.objectContaining({ id: after!.id, startDate: '2026-11-16' }) },
        ]),
      );
    });

    it('logs the lesson as changed when it is the middle itself, and nobody as the one who did it when the caller is no user', async () => {
      school.add(lesson(A, { startDate: '2026-11-04' }));
      const { after } = await service.split(A, { from: '2026-11-02', to: '2026-11-04' }, testUser({ userId: undefined }));
      expect(school.log.map((entry) => [entry.masterLessonId, entry.action, entry.actorId])).toEqual([
        [after!.id, 'CREATE', null],
        [A, 'UPDATE', null],
      ]);
      expect(school.log[1]).toMatchObject({ before: { endDate: null }, after: { endDate: '2026-11-08' } });
    });

    it('takes the mode, the läsår beside a publication, the läsår, and the lesson, in that order and before anything is written', async () => {
      school.add(lesson(A));
      await service.split(A, { from: '2026-11-02' }, user);
      expect(school.steps.slice(0, 4)).toEqual([`mode of ${SCHOOL}`, `beside the publication of ${SCHOOL},${YEAR}`, `year ${YEAR}`, `lessons ${A}`]);
      expect(school.steps.slice(4).every((step) => /^(create|update) /.test(step))).toBe(true);
    });

    it('fails when the lock of the läsår has no name: going on would be to go on without it', async () => {
      school.add(lesson(A));
      school.yearLock = null;
      const before = school.everything();
      await expect(service.split(A, { from: '2026-11-02' }, user)).rejects.toThrow('a school and a läsår are needed to name the lock');
      expect(school.everything()).toEqual(before);
    });

    it('is refused when the lesson was removed while it waited for the lesson\'s row', async () => {
      school.add(lesson(A));
      school.beforeHeld = () => school.lessons.delete(A);
      await expect(service.split(A, { from: '2026-11-02' }, user)).rejects.toMatchObject({ status: 404 });
      expect([school.lessons.size, school.log]).toEqual([0, []]);
    });

    it('is decided by the lesson as it is when its row is held, and not as it was before the wait', async () => {
      school.add(lesson(A));
      school.beforeHeld = () => school.add(lesson(A, { endDate: '2026-10-28' }));
      await expect(service.split(A, { from: '2026-11-02' }, user)).rejects.toMatchObject({ status: 400, response: expect.objectContaining({ code: 'SPLIT_NOTHING_FROM' }) });
      expect([school.weeksOf(A), school.lessons.size]).toEqual([[null, '2026-10-28'], 1]);
    });

    describe('with a period of the week of 2 November', () => {
      const period = { from: '2026-11-02', to: '2026-11-06' };
      const lov = { startDate: day('2026-11-02'), endDate: day('2026-11-08'), minGradeLevel: null, maxGradeLevel: null };

      it('is refused when the week is lov: there is nothing in it to change', async () => {
        school.add(lesson(A));
        school.breaks = [{ ...lov, academicYearId: YEAR }];
        await refused(() => service.split(A, period, user), 400, 'SPLIT_NOTHING_IN_PERIOD');
      });

      it('is made when the lov is another läsår\'s', async () => {
        school.add(lesson(A));
        school.breaks = [{ ...lov, academicYearId: OTHER_YEAR }];
        expect((await service.split(A, period, user)).after).not.toBeNull();
      });

      it('is refused for a lesson of the even weeks, since it is week 45, and made the week after', async () => {
        school.add(lesson(A, { recurrence: 'EVEN_WEEKS' }));
        await refused(() => service.split(A, period, user), 400, 'SPLIT_NOTHING_IN_PERIOD');
        expect((await service.split(A, { from: '2026-11-09', to: '2026-11-13' }, user)).middle).toMatchObject({ recurrence: 'EVEN_WEEKS', startDate: '2026-11-09', endDate: '2026-11-15' });
      });
    });

    it('is told to the board after the commit, with every part it left, and never when it failed', async () => {
      school.add(lesson(A));
      const { middle, after } = await service.split(A, { from: '2026-11-02', to: '2026-11-06' }, user);
      expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged.mock.calls).toEqual([[SCHOOL, { lessonIds: [A, middle.id, after!.id] }]]);

      realtime.notifyMasterTimetableChanged.mockClear();
      tx.scheduleChangeLog.create.mockRejectedValueOnce(new Error('the log is closed'));
      await expect(service.split(A, { from: '2026-10-05' }, user)).rejects.toThrow('the log is closed');
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
    });

    it('is told at once where there is no commit to wait for', async () => {
      school.add(lesson(A));
      prisma.onCommit.mockReturnValue(false);
      const { middle } = await service.split(A, { from: '2026-11-02' }, user);
      expect(realtime.notifyMasterTimetableChanged.mock.calls).toEqual([[SCHOOL, { lessonIds: [A, middle.id] }]]);
    });
  });

  describe('a merge', () => {
    /** The two halves of a lesson cut at 2 November, each with rows. */
    const halves = (over: Parameters<typeof lesson>[1] = {}) => {
      school.add(full(A, { recurrence: 'ALL_WEEKS', startDate: '2026-09-09', endDate: '2026-11-01' }), full(B, { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: '2026-12-16', ...over }));
      school.lay(A, '2026-10-28');
      school.lay(B, '2026-11-04', '2026-11-11', '2027-01-13');
    };

    it.each([
      ['the first half named first', A, B],
      ['the second half named first', B, A],
    ])('keeps the half that begins first, with the weeks of both and every row, also those outside the weeks, and the other is gone (%s)', async (_name, firstId, secondId) => {
      halves();
      const result = await service.merge({ firstId, secondId }, user);
      expect([...school.lessons.keys()]).toEqual([A]);
      expect(school.lessons.get(A)).toEqual(full(A, { recurrence: 'ALL_WEEKS', startDate: '2026-09-09', endDate: '2026-12-16' }));
      expect(school.daysOn(A)).toEqual(['2026-10-28', '2026-11-04', '2026-11-11', '2027-01-13']);
      expect(school.daysOn(null)).toEqual([]);
      expect(result).toMatchObject({ lesson: { id: A, startDate: '2026-09-09', endDate: '2026-12-16' }, mergedId: B, movedRows: 3 });
      // The rows of two lessons are held in one order, whichever is named first: two merges cannot wait for each other.
      expect(school.steps.slice(0, 4)).toEqual([`mode of ${SCHOOL}`, `beside the publication of ${SCHOOL},${YEAR}`, `year ${YEAR}`, `lessons ${A},${B}`]);
    });

    it.each([
      ['named first', A, B],
      ['named second', B, A],
    ])('keeps the half with no first day, %s, and gives it no days: the two together are the whole läsår', async (_name, firstId, secondId) => {
      school.add(lesson(A, { endDate: '2026-11-01' }), lesson(B, { startDate: '2026-11-02' }));
      expect(await service.merge({ firstId, secondId }, user)).toMatchObject({ mergedId: B, lesson: { id: A, startDate: null, endDate: null } });
      expect(school.weeksOf(A)).toEqual([null, null]);
    });

    it('gives back the lesson that was cut, with its rows', async () => {
      school.add(full(A));
      school.lay(A, '2026-10-28', '2026-11-04', '2026-11-18');
      const before = school.everything() as { lessons: unknown; rows: unknown };
      const { middle } = await service.split(A, { from: '2026-11-02' }, user);
      await service.merge({ firstId: A, secondId: middle.id }, user);
      // The lesson one began with, but somebody's: windows were written (g684 F3), as when a hand edit's window is undone.
      expect(school.everything()).toMatchObject({ rows: before.rows });
      expect(school.lessons.get(A)).toEqual({ ...full(A), isGenerated: false });
    });

    it('is in the change log as a changed lesson and a removed one, each with what it was, and is told to the board after the commit', async () => {
      halves();
      await service.merge({ firstId: B, secondId: A }, user);
      const by = { schoolId: SCHOOL, academicYearId: YEAR, actorId: user.userId };
      expect(school.log).toEqual([
        {
          ...by,
          masterLessonId: A,
          action: 'UPDATE',
          before: expect.objectContaining({ id: A, startDate: '2026-09-09', endDate: '2026-11-01' }),
          after: expect.objectContaining({ id: A, startDate: '2026-09-09', endDate: '2026-12-16' }),
        },
        { ...by, masterLessonId: B, action: 'DELETE', before: expect.objectContaining({ id: B, startDate: '2026-11-02', endDate: '2026-12-16' }) },
      ]);
      expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
      await afterCommit();
      expect(realtime.notifyMasterTimetableChanged.mock.calls).toEqual([[SCHOOL, { lessonIds: [A, B] }]]);
    });

    it('logs nobody as the one who did it when the caller is no user', async () => {
      halves();
      await service.merge({ firstId: A, secondId: B }, testUser({ userId: undefined }));
      expect(school.log.map((entry) => entry.actorId)).toEqual([null, null]);
    });

    it('is refused when either lesson is not there, also one removed while it waited', async () => {
      school.add(full(A, { endDate: '2026-11-01' }));
      await refused(() => service.merge({ firstId: B, secondId: A }, user), 404);
      await refused(() => service.merge({ firstId: A, secondId: B }, user), 404);
      halves();
      school.beforeHeld = () => school.lessons.delete(B);
      await expect(service.merge({ firstId: A, secondId: B }, user)).rejects.toMatchObject({ status: 404 });
      expect([school.weeksOf(A), school.log]).toEqual([['2026-09-09', '2026-11-01'], []]);
    });

    it('in Utkast puts the weeks together and moves no row: the publication takes the rows of the lesson that went into the one that stays', async () => {
      halves();
      school.mode = 'DRAFT';
      const result = await service.merge({ firstId: A, secondId: B }, user);
      expect([...school.lessons.keys()]).toEqual([A]);
      expect(school.weeksOf(A)).toEqual(['2026-09-09', '2026-12-16']);
      expect(result).toMatchObject({ mergedId: B, movedRows: 0 });
      // Nothing was moved: the rows of the lesson that went were let go with it (SET NULL) and are recorded by the database for the publication.
      expect(school.daysOn(A)).toEqual(['2026-10-28']);
      expect(school.daysOn(null)).toEqual(['2026-11-04', '2026-11-11', '2027-01-13']);
    });

    it('the halves of the lesson that goes are halves of the one that stays, and the one that stays is no half of the one that goes', async () => {
      school.add(
        full(A, { recurrence: 'ALL_WEEKS', startDate: '2026-09-09', endDate: '2026-11-01', splitOfId: B }),
        full(B, { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: '2026-12-16' }),
        full('c', { recurrence: 'ALL_WEEKS', startDate: '2026-12-17', splitOfId: B }),
        full('d', { recurrence: 'ALL_WEEKS', startDate: '2026-12-17', splitOfId: 'elsewhere' }),
      );
      await service.merge({ firstId: A, secondId: B }, user);
      expect(school.lessons.get(A)!.splitOfId).toBeNull();
      expect(school.lessons.get('c')!.splitOfId).toBe(A);
      expect(school.lessons.get('d')!.splitOfId).toBe('elsewhere');
    });

    it('is refused between two läsår, and for a lesson that Generera wrote from a förläggning, whichever half it is', async () => {
      halves();
      school.add(full(B, { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', academicYearId: OTHER_YEAR }));
      await refused(() => service.merge({ firstId: A, secondId: B }, user), 400, 'MERGE_NOT_THE_SAME');
      school.add(full(B, { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', fromPlacement: true }));
      await refused(() => service.merge({ firstId: A, secondId: B }, user), 409, 'LESSON_IS_PLACED');
      await refused(() => service.merge({ firstId: B, secondId: A }, user), 409, 'LESSON_IS_PLACED');
    });

    it.each<[string, Partial<Lesson>]>([
      ['ämne', { subjectId: 'another' }],
      ['klass', { studentGroupId: 'another' }],
      ['tid', { dayOfWeek: 4 }],
      ['tid', { startTime: clock('10:05') }],
      ['tid', { endTime: clock('11:05') }],
      ['lärare', { teacherId: null }],
      ['lärare', { coTeacherId: 'another' }],
      ['sal', { roomId: 'another' }],
      ['lås', { isLocked: false }],
      ['parkering', { isParked: true }],
      ['ägare', { isGenerated: false }],
      ['undantag', { exemptFrom: ['FRAME'] }],
      ['undantag', { exemptFrom: [] }],
      ['extra klasser', { extraGroups: [{ studentGroupId: 'class-7b' }] }],
      ['extra klasser', { extraGroups: [{ studentGroupId: 'class-7b' }, { studentGroupId: 'another' }] }],
      ['extra klasser', { extraGroups: ['class-7b', 'class-7c', 'another'].map((studentGroupId) => ({ studentGroupId })) }],
      ['elever', { participants: [] }],
      ['elever', { participants: [{ studentId: 'pupil-1' }, { studentId: 'another' }] }],
    ])('is refused when the halves differ in %s alone (%j), and says so, whichever is named first', async (field, over) => {
      const { startDate: _start, endDate: _end, ...other } = over;
      halves(other);
      for (const [firstId, secondId] of [[A, B], [B, A]] as const) {
        const before = school.everything();
        const refusal = service.merge({ firstId, secondId }, user);
        await expect(refusal).rejects.toMatchObject({ status: 409, response: { code: 'MERGE_NOT_THE_SAME', params: { fields: field }, message: expect.stringContaining(`de skiljer sig i ${field}.`) } });
        expect(school.everything()).toEqual(before);
      }
    });

    it('names everything the halves differ in, in the refusal and to the client', async () => {
      halves({ teacherId: null, roomId: null, participants: [] });
      await expect(service.merge({ firstId: A, secondId: B }, user)).rejects.toMatchObject({
        response: { params: { field: 'TEACHER', second: 'ROOM', more: 1, fields: 'lärare, sal, elever' }, message: expect.stringContaining('de skiljer sig i lärare, sal, elever.') },
      });
    });

    it('does not mind in which order the exemptions, the other classes and the pupils come', async () => {
      halves({
        exemptFrom: ['LUNCH', 'FRAME'],
        extraGroups: [{ studentGroupId: 'class-7c' }, { studentGroupId: 'class-7b' }],
        participants: [{ studentId: 'pupil-2' }, { studentId: 'pupil-1' }],
      });
      await expect(service.merge({ firstId: A, secondId: B }, user)).resolves.toMatchObject({ mergedId: B });
    });

    it.each([
      ['another parity', { recurrence: 'ODD_WEEKS' }, 'MERGE_RECURRENCE', 'olika paritet'],
      ['a week that both are held in', { startDate: '2026-10-26' }, 'MERGE_OVERLAP', 'hålls samma vecka'],
      ['a school week between them', { startDate: '2026-11-09' }, 'MERGE_GAP', 'Det finns veckor mellan'],
    ])('is refused for %s, with its own code and words', async (_name, over, code, words) => {
      halves(over);
      await refused(() => service.merge({ firstId: A, secondId: B }, user), 409, code);
      await expect(service.merge({ firstId: A, secondId: B }, user)).rejects.toMatchObject({ response: { message: expect.stringContaining(words) } });
    });

    it('is made over a week between them that is lov for the class', async () => {
      halves({ startDate: '2026-11-09' });
      const lov = { academicYearId: YEAR, startDate: day('2026-11-02'), endDate: day('2026-11-06') };
      school.breaks = [{ ...lov, minGradeLevel: 8, maxGradeLevel: 9 }];
      await refused(() => service.merge({ firstId: A, secondId: B }, user), 409, 'MERGE_GAP');
      school.breaks = [{ ...lov, minGradeLevel: 7, maxGradeLevel: 9 }];
      await expect(service.merge({ firstId: A, secondId: B }, user)).resolves.toMatchObject({ lesson: { startDate: '2026-09-09', endDate: '2026-12-16' } });
    });

    it.each([
      ['first', A, { startDate: '2026-09-09', endDate: '2026-11-01' }],
      ['second', B, { startDate: '2026-11-02', endDate: '2026-12-16' }],
    ])('is decided by the lessons as they are when their rows are held, and not as they were before the wait (the half named %s was given another room)', async (_name, id, weeks) => {
      halves();
      school.beforeHeld = () => school.add(full(id, { recurrence: 'ALL_WEEKS', ...weeks, roomId: 'another' }));
      await expect(service.merge({ firstId: A, secondId: B }, user)).rejects.toMatchObject({ response: { code: 'MERGE_NOT_THE_SAME', params: { fields: 'sal' } } });
      expect([...school.lessons.keys()]).toEqual([A, B]);
    });
  });

  describe('what a lesson can be put together with', () => {
    const candidates = (id = A) => service.mergeCandidates(id, user);

    it('is the halves on either side of it, in the order of their ids, each with its weeks and the weeks of the two together', async () => {
      school.add(
        lesson(B, { startDate: '2026-11-16' }),
        lesson(A, { startDate: '2026-11-02', endDate: '2026-11-15' }),
        lesson('aaaaaaaa-0000-4000-8000-000000000000', { endDate: '2026-11-01' }),
      );
      const before = school.everything();
      expect(await service.mergeCandidates(A, user)).toEqual([
        { id: 'aaaaaaaa-0000-4000-8000-000000000000', recurrence: 'ALL_WEEKS', startDate: null, endDate: '2026-11-01', merged: { recurrence: 'ALL_WEEKS', startDate: null, endDate: '2026-11-15' } },
        { id: B, recurrence: 'ALL_WEEKS', startDate: '2026-11-16', endDate: null, merged: { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: null } },
      ]);
      expect(school.everything()).toEqual(before);
    });

    it.each<[string, Parameters<typeof lesson>[1]]>([
      ['differs in more than the weeks', { roomId: 'another' }],
      ['is at another time', { startTime: clock('10:05') }],
      ['is held the same weeks', { startDate: '2026-10-26' }],
      ['has a school week between', { startDate: '2026-11-09' }],
      ['is in another läsår', { academicYearId: OTHER_YEAR }],
      ['was written by Generera from a förläggning', { fromPlacement: true }],
    ])('is never a lesson that %s, and a merge of the two is refused', async (_name, over) => {
      school.add(lesson(A, { endDate: '2026-11-01' }), lesson(B, { startDate: '2026-11-02' }));
      expect(await candidates()).toMatchObject([{ id: B }]);
      school.add(lesson(B, { startDate: '2026-11-02', ...over }));
      expect(await candidates()).toStrictEqual([]);
      await expect(service.merge({ firstId: A, secondId: B }, user)).rejects.toMatchObject({ response: { code: expect.any(String) } });
    });

    it('is none for a lesson that Generera wrote from a förläggning, and a lesson that is not there is a 404', async () => {
      school.add(lesson(A, { endDate: '2026-11-01', fromPlacement: true }), lesson(B, { startDate: '2026-11-02' }));
      expect(await candidates()).toStrictEqual([]);
      await expect(candidates('aaaaaaaa-0000-4000-8000-000000000009')).rejects.toMatchObject({ status: 404 });
    });

    it('is never the lesson itself, also when it ends before it begins and so overlaps nothing: a merge of a lesson with itself is refused', async () => {
      school.add(lesson(A, { startDate: '2026-11-09', endDate: '2026-11-05' }));
      expect(await candidates()).toStrictEqual([]);
      await refused(() => service.merge({ firstId: A, secondId: A }, user), 400, 'MERGE_SAME_LESSON');
    });
  });

  it('does nothing for an account without a school: a cut and a merge are refused before anything is read', async () => {
    school.add(lesson(A, { endDate: '2026-11-01' }), lesson(B, { startDate: '2026-11-02' }));
    const nobody = testUser({ schoolId: undefined });
    await refused(() => service.split(A, { from: '2026-10-05' }, nobody), 403);
    await refused(() => service.merge({ firstId: A, secondId: B }, nobody), 403);
    expect(school.steps).toEqual([]);
    expect(tx.masterLesson.findUnique).not.toHaveBeenCalled();
  });
});
