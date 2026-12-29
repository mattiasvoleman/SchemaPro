import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { createPrismaMock, createTxMock, testUser, type PrismaMock, type TxMock } from '../../test/utils/prisma-mock';
import * as rosterModule from '../year-rollover/projected-rosters';
import * as judgeModule from './lesson-judge';
import { LessonSplitService } from './lesson-split.service';
import type { MasterLessonsService } from './master-lessons.service';

/*
 * E6-2: the branches of the cut that a database probe reaches awkwardly: what is refused before anything is written, and what a cut does not write. The windows, the rows
 * and the properties are probe-dela-lektion.ts (a real database, as the API's role); the pure half is lesson-weeks*.spec.ts.
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const YEAR = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const LESSON = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const GROUP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SUBJECT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const user = testUser();

const lesson = (over: Record<string, unknown> = {}) => ({
  id: LESSON,
  schoolId: SCHOOL,
  academicYearId: YEAR,
  subjectId: SUBJECT,
  studentGroupId: GROUP,
  teacherId: null,
  coTeacherId: null,
  roomId: null,
  dayOfWeek: 3,
  startTime: new Date('1970-01-01T10:00:00.000Z'),
  endTime: new Date('1970-01-01T11:00:00.000Z'),
  isLocked: false,
  isParked: false,
  isGenerated: false,
  fromPlacement: false,
  exemptFrom: [],
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  extraGroups: [],
  participants: [],
  academicYear: { startDate: new Date('2026-08-17T00:00:00.000Z'), endDate: new Date('2027-06-11T00:00:00.000Z') },
  studentGroup: { gradeLevel: 7 },
  ...over,
});

/** The text of a raw statement, whether it was sent as a tagged template (the strings first) or as a Prisma.sql object. */
const textOf = (query: unknown): string => (Array.isArray(query) ? (query as readonly string[]).join('?') : ((query as { strings?: readonly string[] }).strings ?? []).join('?'));

describe('LessonSplitService', () => {
  let tx: TxMock;
  let prisma: PrismaMock;
  let realtime: { notifyMasterTimetableChanged: jest.Mock };
  let service: LessonSplitService;
  const updateIn = jest.fn();
  let queries: string[];

  /** The raw statements the world answers: the mode, the row lock, the block of the lesson. */
  const world = (answers: { mode?: 'DIRECT' | 'DRAFT'; block?: Array<Record<string, unknown>>; held?: boolean } = {}) => {
    tx.$queryRaw.mockImplementation(async (query: unknown) => {
      const text = textOf(query);
      queries.push(text);
      if (/enter_grundschema_write/.test(text)) return [{ mode: answers.mode ?? 'DIRECT' }];
      if (/FOR NO KEY UPDATE/.test(text)) return answers.held === false ? [] : [{ id: LESSON }];
      if (/"TeachingRequirements" own/.test(text)) return answers.block ?? [];
      return [];
    });
  };

  beforeEach(() => {
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    realtime = { notifyMasterTimetableChanged: jest.fn() };
    service = new LessonSplitService(prisma as unknown as PrismaService, realtime as unknown as RealtimeService, { updateIn } as unknown as MasterLessonsService);
    queries = [];
    tx.schoolBreak.findMany.mockResolvedValue([]);
    tx.masterLesson.findUnique.mockResolvedValue(lesson());
    world();
  });

  it('says 404 for a lesson that is not there, and writes nothing', async () => {
    tx.masterLesson.findUnique.mockResolvedValue(null);
    await expect(service.split(LESSON, { from: '2026-11-02' }, user)).rejects.toMatchObject({ status: 404 });
    expect(tx.masterLesson.create).not.toHaveBeenCalled();
  });

  it('refuses a lesson that Generera wrote from a förläggning (LESSON_IS_PLACED) before it writes anything', async () => {
    tx.masterLesson.findUnique.mockResolvedValue(lesson({ fromPlacement: true }));
    await expect(service.split(LESSON, { from: '2026-11-02' }, user)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'LESSON_IS_PLACED' }) });
    expect(tx.masterLesson.create).not.toHaveBeenCalled();
    expect(tx.masterLesson.update).not.toHaveBeenCalled();
  });

  it('takes the year beside a publication, shared and tried (never waited for), before the year\'s regeneration lock, and is refused 409 PUBLISH_IN_PROGRESS when a publication holds it', async () => {
    const taken: string[] = [];
    tx.$queryRaw.mockImplementation(async (query: unknown) => {
      const text = textOf(query);
      taken.push(text);
      if (/pg_try_advisory_xact_lock_shared/.test(text)) return [{ got: false }];
      if (/enter_grundschema_write/.test(text)) return [{ mode: 'DIRECT' }];
      return [];
    });
    await expect(service.split(LESSON, { from: '2026-11-02' }, user)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'PUBLISH_IN_PROGRESS' }) });
    expect(taken.some((text) => /hashtextextended\('publication-year:'/.test(text))).toBe(true);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.masterLesson.create).not.toHaveBeenCalled();
    await expect(service.merge({ firstId: LESSON, secondId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, user)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'PUBLISH_IN_PROGRESS' }) });
    expect(tx.masterLesson.delete).not.toHaveBeenCalled();
  });

  it('refuses a lesson that stands on the tray (SPLIT_PARKED): its halves would be a brick of no post, and found nowhere', async () => {
    tx.masterLesson.findUnique.mockResolvedValue(lesson({ isParked: true }));
    await expect(service.split(LESSON, { from: '2026-11-02' }, user)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'SPLIT_PARKED' }) });
    expect(tx.masterLesson.create).not.toHaveBeenCalled();
    expect(tx.masterLesson.update).not.toHaveBeenCalled();
  });

  it('refuses a lesson on the tray also when many are cut at once (splitManyIn), and writes nothing', async () => {
    tx.masterLesson.findMany.mockResolvedValue([lesson({ isParked: true })]);
    await expect(service.splitManyIn(tx as never, [LESSON], '2026-11-02', user)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'SPLIT_PARKED' }) });
    expect(tx.masterLesson.createMany).not.toHaveBeenCalled();
    expect(tx.masterLesson.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a lesson that is a member of a parallel block, with the block named, and writes nothing (SPLIT_BLOCK)', async () => {
    world({
      block: [
        {
          blockId: 'b1',
          name: 'Språkval',
          otherPostId: 'p2',
          id: null,
          studentGroupId: null,
          subjectId: null,
          dayOfWeek: null,
          startTime: null,
          endTime: null,
          recurrence: null,
          startDate: null,
          endDate: null,
          isGenerated: null,
          isLocked: null,
        },
      ],
    });
    await expect(service.split(LESSON, { from: '2026-11-02' }, user)).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'SPLIT_BLOCK', message: expect.stringContaining('Språkval'), params: { block: expect.stringContaining('Språkval') } }),
    });
    expect(tx.masterLesson.create).not.toHaveBeenCalled();
    expect(tx.masterLesson.update).not.toHaveBeenCalled();
  });

  it('cuts a post that is alone in its block: it has no other member to stand outside of', async () => {
    world({ block: [{ blockId: 'b1', name: 'Ensam', otherPostId: null, id: null }] });
    tx.masterLesson.create.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    tx.masterLesson.update.mockResolvedValue(lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }));
    tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    const result = await service.split(LESSON, { from: '2026-11-02' }, user);
    expect(result.middle.id).toBe('new-b');
  });

  it.each([
    ['a day that is no Monday', { from: '2026-11-03' }, 'SPLIT_FROM_NOT_A_MONDAY'],
    ['a week outside the läsår', { from: '2025-11-03' }, 'SPLIT_FROM_OUTSIDE_YEAR'],
    ['a period that ends before it begins', { from: '2026-11-09', to: '2026-11-02' }, 'SPLIT_TO_BEFORE_FROM'],
    ['a date that does not exist (the platform reads 2027-02-29 as the Monday 1 March)', { from: '2027-02-29' }, 'SPLIT_INVALID_DATE'],
  ])('answers 400 %s with the code of the refusal, and writes nothing', async (_name, dto, code) => {
    await expect(service.split(LESSON, dto, user)).rejects.toMatchObject({ status: 400, response: expect.objectContaining({ code }) });
    expect(tx.masterLesson.create).not.toHaveBeenCalled();
    expect(tx.masterLesson.update).not.toHaveBeenCalled();
  });

  it('says in words that a lesson that ended is not held from the week (NOTHING_FROM)', async () => {
    tx.masterLesson.findUnique.mockResolvedValue(lesson({ endDate: new Date('2026-10-30T00:00:00.000Z') }));
    await expect(service.split(LESSON, { from: '2026-11-02' }, user)).rejects.toMatchObject({
      status: 400,
      response: expect.objectContaining({ code: 'SPLIT_NOTHING_FROM', message: expect.stringContaining('Lektionen hålls inte från den veckan') }),
    });
  });

  it('counts the school\'s lov for the lesson\'s class: a lesson whose whole remainder is lov is not held from the week', async () => {
    tx.masterLesson.findUnique.mockResolvedValue(lesson({ startDate: new Date('2026-11-04T00:00:00.000Z'), endDate: new Date('2026-11-11T00:00:00.000Z') }));
    tx.schoolBreak.findMany.mockResolvedValue([{ startDate: new Date('2026-11-02T00:00:00.000Z'), endDate: new Date('2026-11-13T00:00:00.000Z'), minGradeLevel: null, maxGradeLevel: null }]);
    await expect(service.split(LESSON, { from: '2026-11-02' }, user)).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SPLIT_NOTHING_FROM' }) });
    // a lov for other years does not close this class
    tx.schoolBreak.findMany.mockResolvedValue([{ startDate: new Date('2026-11-02T00:00:00.000Z'), endDate: new Date('2026-11-13T00:00:00.000Z'), minGradeLevel: 9, maxGradeLevel: 9 }]);
    tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson());
    await expect(service.split(LESSON, { from: '2026-11-02' }, user)).resolves.toMatchObject({ before: null });
  });

  it('makes no lesson and writes no log when nothing stood before the week and nothing changes', async () => {
    tx.masterLesson.findUnique.mockResolvedValue(lesson({ startDate: new Date('2026-11-04T00:00:00.000Z') }));
    tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson({ startDate: new Date('2026-11-04T00:00:00.000Z') }));
    const result = await service.split(LESSON, { from: '2026-11-02' }, user);
    expect(result).toMatchObject({ before: null, after: null, movedRows: { middle: 0, after: 0 } });
    expect(tx.masterLesson.create).not.toHaveBeenCalled();
    expect(tx.masterLesson.update).not.toHaveBeenCalled();
    expect(tx.scheduleChangeLog.create).not.toHaveBeenCalled();
  });

  it('holds the year, the lesson and then its rows, in that order, and says who changed afterwards', async () => {
    tx.masterLesson.create.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    tx.masterLesson.update.mockResolvedValue(lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }));
    tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    await service.split(LESSON, { from: '2026-11-02' }, user);
    const order = (pattern: RegExp) => queries.findIndex((text) => pattern.test(text));
    const executed = (tx.$executeRaw.mock.calls as unknown[][]).map(([query]) => textOf(query));
    expect(executed.some((text) => /lock_years_for_grundschema_edit/.test(text))).toBe(true);
    expect(order(/FOR NO KEY UPDATE/)).toBeGreaterThan(order(/enter_grundschema_write/));
    expect(order(/FROM "CalendarLessons" c WHERE c\."masterLessonId".*FOR UPDATE OF c/)).toBeGreaterThan(order(/FOR NO KEY UPDATE/));
    expect(executed.some((text) => /app\.keep_exemptions/.test(text))).toBe(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(realtime.notifyMasterTimetableChanged).toHaveBeenCalledWith(SCHOOL, { lessonIds: [LESSON, 'new-b'] });
  });

  it('cuts a lesson of a block when the card is cut as a whole (E6-5), and not alone', async () => {
    world({ block: [{ blockId: 'b', name: 'Språkval', otherPostId: 'p2', id: null }] });
    await expect(service.splitIn(tx as never, LESSON, { from: '2026-11-02' }, user)).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SPLIT_BLOCK' }) });
    tx.masterLesson.create.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    tx.masterLesson.update.mockResolvedValue(lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }));
    tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    await expect(service.splitIn(tx as never, LESSON, { from: '2026-11-02' }, user, true, true)).resolves.toMatchObject({ middle: expect.objectContaining({ id: 'new-b' }) });
  });

  it('tells the board nothing of a quiet cut: the caller says it when it knows the cut stands (g685 F5)', async () => {
    tx.masterLesson.create.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    tx.masterLesson.update.mockResolvedValue(lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }));
    tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    await service.splitIn(tx as never, LESSON, { from: '2026-11-02' }, user, true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(realtime.notifyMasterTimetableChanged).not.toHaveBeenCalled();
  });

  it('stamps the rows it moves with a time of the API\'s, never the database\'s: the calendar feed reads its version from it (g566b)', async () => {
    tx.masterLesson.create.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    tx.masterLesson.update.mockResolvedValue(lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }));
    tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    const before = Date.now();
    await service.split(LESSON, { from: '2026-11-02' }, user);
    const moves = (tx.$executeRaw.mock.calls as unknown[][])
      .map(([sql]) => sql as { strings?: readonly string[]; values?: readonly unknown[] })
      .filter((sql) => (sql.strings ?? []).join('').includes('UPDATE "CalendarLessons"'));
    expect(moves.length).toBeGreaterThan(0);
    for (const move of moves) {
      expect((move.strings ?? []).join('?')).not.toMatch(/now\(\)|CURRENT_TIMESTAMP/i);
      const stamp = (move.values ?? []).find((value): value is Date => value instanceof Date)!;
      expect(stamp.getTime()).toBeGreaterThanOrEqual(before);
      expect(stamp.getTime()).toBeLessThanOrEqual(Date.now());
    }
  });

  describe('with a change (E6-3): the cut and what applies from the week, in one transaction', () => {
    const NEW = 'new-b';
    const cut = () => {
      tx.masterLesson.create.mockResolvedValue(lesson({ id: NEW, startDate: new Date('2026-11-02T00:00:00.000Z') }));
      tx.masterLesson.update.mockResolvedValue(lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }));
      tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson({ id: NEW, startDate: new Date('2026-11-02T00:00:00.000Z') }));
    };
    beforeEach(() => updateIn.mockReset().mockResolvedValue({ id: NEW, dayOfWeek: 2, propagatedLessons: 4, warnings: [] }));

    it('writes the change on the part from the week, after the cut and its rows, with the same transaction and the same user, and answers what the change answered', async () => {
      cut();
      const order: string[] = [];
      tx.$executeRaw.mockImplementation(async (query: unknown) => {
        if (/UPDATE "CalendarLessons"/.test(textOf(query))) order.push('rows');
        return 1;
      });
      updateIn.mockImplementation(async () => {
        order.push('change');
        return { id: NEW, dayOfWeek: 2, propagatedLessons: 4, warnings: [] };
      });
      const result = await service.split(LESSON, { from: '2026-11-02', change: { dayOfWeek: 2 } }, user);
      expect(updateIn).toHaveBeenCalledWith(tx, NEW, { dayOfWeek: 2, isLocked: true }, user, undefined, undefined);
      expect(order).toEqual(['rows', 'change']);
      expect(result.middle).toMatchObject({ id: NEW, dayOfWeek: 2 });
      expect(result.changed).toMatchObject({ propagatedLessons: 4 });
      expect(result.before).not.toBeNull();
    });

    it('writes the change on the lesson itself when nothing stood before the week', async () => {
      tx.masterLesson.findUnique.mockResolvedValue(lesson({ startDate: new Date('2026-11-04T00:00:00.000Z') }));
      tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson({ startDate: new Date('2026-11-04T00:00:00.000Z') }));
      await service.split(LESSON, { from: '2026-11-02', change: { dayOfWeek: 2 } }, user);
      expect(updateIn).toHaveBeenCalledWith(tx, LESSON, { dayOfWeek: 2, isLocked: true }, user, undefined, undefined);
      // The lesson itself is the part, and it is no longer Generera's (g684 F3).
      expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: LESSON }, data: { isGenerated: false }, select: { id: true } });
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
    });

    it('is refused as the change is refused, which rolls the whole transaction back: the cut is not kept', async () => {
      cut();
      updateIn.mockRejectedValue(new ConflictException({ code: 'MASTER_LESSON_REFUSED' }));
      await expect(service.split(LESSON, { from: '2026-11-02', change: { dayOfWeek: 2 } }, user)).rejects.toMatchObject({ response: { code: 'MASTER_LESSON_REFUSED' } });
      // One transaction (withRls once) holds the cut and the change.
      expect(prisma.withRls).toHaveBeenCalledTimes(1);
    });

    it('locks the part and makes it somebody\'s, whatever the change said of the lock, and says the lock it put on as a move says it (g684 F3)', async () => {
      cut();
      const result = await service.split(LESSON, { from: '2026-11-02', change: { teacherId: 't-2', isLocked: false } }, user);
      expect(updateIn).toHaveBeenCalledWith(tx, NEW, { teacherId: 't-2', isLocked: true }, user, undefined, undefined);
      expect(tx.masterLesson.update).toHaveBeenCalledWith({ where: { id: NEW }, data: { isGenerated: false }, select: { id: true } });
      expect(result.changed).toMatchObject({ lockedByMove: true });
    });

    it('says no lock put on when the lesson was locked already', async () => {
      tx.masterLesson.findUnique.mockResolvedValue(lesson({ isLocked: true }));
      cut();
      const result = await service.split(LESSON, { from: '2026-11-02', change: { teacherId: 't-2' } }, user);
      expect(result.changed).not.toHaveProperty('lockedByMove');
    });

    it('calls no change and answers none when it is given none', async () => {
      cut();
      const result = await service.split(LESSON, { from: '2026-11-02' }, user);
      expect(updateIn).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('changed');
    });

    it.each([['recurrence', 'ODD_WEEKS'], ['startDate', '2026-11-09'], ['endDate', null]])('refuses a change of %s before the transaction is opened', async (field, value) => {
      await expect(service.split(LESSON, { from: '2026-11-02', change: { [field]: value } }, user)).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SPLIT_CHANGE_WINDOW' }) });
      expect(prisma.withRls).not.toHaveBeenCalled();
    });
  });

  describe('merge', () => {
    it('refuses a lesson with itself, by name', async () => {
      await expect(service.merge({ firstId: LESSON, secondId: LESSON }, user)).rejects.toMatchObject({ status: 400, response: expect.objectContaining({ code: 'MERGE_SAME_LESSON' }) });
    });

    it('refuses two lessons of different school years, with the params the web chooses its sentence by', async () => {
      const other = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
      tx.$queryRaw.mockImplementation(async (query: unknown) => {
        const text = textOf(query);
        if (/FOR NO KEY UPDATE/.test(text)) return [{ id: LESSON }, { id: other }];
        return [];
      });
      tx.masterLesson.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => (where.id === LESSON ? lesson() : lesson({ id: other, academicYearId: 'another-year' })));
      await expect(service.merge({ firstId: LESSON, secondId: other }, user)).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({ code: 'MERGE_NOT_THE_SAME', params: { field: 'YEAR', second: 'NONE', more: 0, fields: '' } }),
      });
    });

    it('refuses two lessons that differ in more than the weeks, and names what differs', async () => {
      const other = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
      tx.$queryRaw.mockImplementation(async (query: unknown) => {
        const text = textOf(query);
        if (/FOR NO KEY UPDATE/.test(text)) return [{ id: LESSON }, { id: other }];
        return [];
      });
      tx.masterLesson.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === LESSON ? lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }) : lesson({ id: other, teacherId: 'someone', roomId: 'a-room', startDate: new Date('2026-11-02T00:00:00.000Z') }),
      );
      await expect(service.merge({ firstId: LESSON, secondId: other }, user)).rejects.toMatchObject({
        status: 409,
        response: expect.objectContaining({ code: 'MERGE_NOT_THE_SAME', params: { field: 'TEACHER', second: 'ROOM', more: 0, fields: 'lärare, sal' } }),
      });
      expect(tx.masterLesson.delete).not.toHaveBeenCalled();
    });
  });
  describe('the class\u2019s break (E7a, lunchdomaren och datum): a cut and a merge ask it of the lessons as they will stand', () => {
    const OTHER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    const refusal = { reason: 'LUNCH', params: { noBreak: 1, className: '7A', day: 3, minutes: 30, windowStart: '11:00', windowEnd: '12:30', cut: 1 } };
    let asked: jest.SpyInstance;
    beforeEach(() => {
      asked = jest.spyOn(judgeModule, 'lunchRefusalOfLandings').mockResolvedValue({ refusal: null, taken: null });
      jest.spyOn(rosterModule, 'rostersOfYear').mockResolvedValue({} as never);
    });
    afterEach(() => jest.restoreAllMocks());
    const arrangeCut = () => {
      tx.masterLesson.create.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
      tx.masterLesson.update.mockResolvedValue(lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }));
      tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson({ id: 'new-b', startDate: new Date('2026-11-02T00:00:00.000Z') }));
    };
    const arrangeMerge = () => {
      tx.$queryRaw.mockImplementation(async (query: unknown) => {
        const text = textOf(query);
        if (/enter_grundschema_write/.test(text)) return [{ mode: 'DIRECT' }];
        if (/FOR NO KEY UPDATE/.test(text)) return [{ id: LESSON }, { id: OTHER }];
        return [];
      });
      tx.masterLesson.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === LESSON ? lesson({ endDate: new Date('2026-11-01T00:00:00.000Z') }) : lesson({ id: OTHER, startDate: new Date('2026-11-02T00:00:00.000Z') }),
      );
      tx.masterLesson.update.mockResolvedValue(lesson());
      tx.masterLesson.findUniqueOrThrow.mockResolvedValue(lesson());
    };

    it('asks the break of a cut, naming the lessons as they will stand (the first half keeps the id, the second is new) and the one that leaves, and says it is a cut', async () => {
      arrangeCut();
      await service.split(LESSON, { from: '2026-11-02' }, user);
      expect(asked).toHaveBeenCalledTimes(1);
      const [, , input, options] = asked.mock.calls[0]!;
      expect(input.change).toBe('CUT');
      expect(input.weekday).toBe(3);
      expect([...input.leaving]).toEqual([LESSON]);
      expect(input.landings.map((landing: { id: string | null; window: object }) => [landing.id, landing.window])).toEqual([
        [LESSON, { startDate: null, endDate: '2026-11-01', recurrence: 'ALL_WEEKS' }],
        [null, { startDate: '2026-11-02', endDate: null, recurrence: 'ALL_WEEKS' }],
      ]);
      expect(options).toMatchObject({ forWrite: true, lockRows: [LESSON] });
    });

    it('is refused, and nothing is written, when the break says no to the cut', async () => {
      arrangeCut();
      asked.mockResolvedValue({ refusal, taken: null });
      await expect(service.split(LESSON, { from: '2026-11-02' }, user)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'MASTER_LESSON_REFUSED', params: expect.objectContaining({ reason: 'LUNCH', cut: 1 }) }) });
      expect(tx.masterLesson.create).not.toHaveBeenCalled();
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
      expect(tx.scheduleChangeLog.create).not.toHaveBeenCalled();
    });

    it('asks nothing of a lesson Generera laid and nobody took over, which is no lock to the engine, and the cut goes through', async () => {
      arrangeCut();
      tx.masterLesson.findUnique.mockResolvedValue(lesson({ isGenerated: true, isLocked: false }));
      await service.split(LESSON, { from: '2026-11-02' }, user);
      expect(asked).not.toHaveBeenCalled();
      expect(tx.masterLesson.create).toHaveBeenCalled();
    });

    it('asks the break of a merge with the merged lesson as it will stand, both halves gone from where they stood, both rows held, and says it is a merge', async () => {
      arrangeMerge();
      await service.merge({ firstId: LESSON, secondId: OTHER }, user);
      expect(asked).toHaveBeenCalledTimes(1);
      const [, , input, options] = asked.mock.calls[0]!;
      expect(input.change).toBe('MERGED');
      expect([...input.leaving].sort()).toEqual([LESSON, OTHER]);
      expect(input.landings.map((landing: { id: string | null; window: object }) => [landing.id, landing.window])).toEqual([[LESSON, { startDate: null, endDate: null, recurrence: 'ALL_WEEKS' }]]);
      expect(options).toMatchObject({ forWrite: true, lockRows: [LESSON, OTHER] });
    });

    it('asks nothing of a merge of two halves that are parked: a parked lesson stands nowhere, so it takes no break (g610 L-1/L-3; only mergeIn can reach the test, splitIn refuses a parked lesson first)', async () => {
      arrangeMerge();
      const parked = (over: object) => lesson({ isParked: true, isLocked: true, ...over });
      tx.masterLesson.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === LESSON ? parked({ endDate: new Date('2026-11-01T00:00:00.000Z') }) : parked({ id: OTHER, startDate: new Date('2026-11-02T00:00:00.000Z') }),
      );
      await service.merge({ firstId: LESSON, secondId: OTHER }, user);
      expect(asked).not.toHaveBeenCalled();
      expect(tx.masterLesson.delete).toHaveBeenCalled();
    });

    it('is refused, and nothing is written, when the break says no to the merge', async () => {
      arrangeMerge();
      asked.mockResolvedValue({ refusal: { ...refusal, params: { ...refusal.params, cut: undefined, merged: 1 } }, taken: null });
      await expect(service.merge({ firstId: LESSON, secondId: OTHER }, user)).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'MASTER_LESSON_REFUSED' }) });
      expect(tx.masterLesson.update).not.toHaveBeenCalled();
      expect(tx.masterLesson.delete).not.toHaveBeenCalled();
    });
  });
});
