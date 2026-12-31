import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { rowsWritten, stampWritten, statementsLike, textOf } from '../../test/utils/set-writes';
import type { PrismaClient } from '@prisma/client';
import { propagateTemplateChange, removedOnUpdate, removedOnUpdateAsCarried, standingDays, twinsOf, wouldRemoveOnUpdate } from './propagate-template';
import { writeCollectedTeachers, type TeacherWrites } from './lesson-teacher-rows';
import type { AheadRow } from './hold-lesson-rows';
import { NOT_MOVED } from './moved-from';
import { breakDaysOf, closuresByDateOf, type PublishDaysContext } from './publish-days';
import { PUBLISH_NOTE_TEACHER_UNAVAILABLE } from './calendar.service';

const NOW = new Date('2026-10-12T06:00:00.000Z'); // Monday 08:00 in Stockholm
/** A row with no lesson log (Lektionslogg); a note to the substitute is app.substitute_noted_lessons's answer. */
const NO_LOG = { lessonLogs: 0 };
/** What hangs on a row besides its own fields (lost-day-operations.ts): none of it, for a row of these tests. */
const NO_HANGING = { pupilMove: false, absenceCover: false, coverRequest: false, dayMoved: false };
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const time = (h: number, m = 0) => new Date(Date.UTC(1970, 0, 1, h, m));
/** A raw statement as the mock keeps it: its text with a ? where each value goes, and the values. */
type Raw = { strings?: readonly string[]; values?: readonly unknown[] };
/** The statement that holds the change's rows before any is written (holdLessonRows), and what a database that has every row answers it. */
const isHold = (query: Raw) => /FOR NO KEY UPDATE/.test((query.strings ?? []).join('?'));
/** Who a day's decision keeps off the rows (keptOffRows): asked where the change puts somebody on a row. */
const isKeptOffRead = (query: Raw) => /FROM "TeacherAbsenceCovers" d/.test((query.strings ?? []).join('?'));
/** The school's day (schoolDayOf): asked before the rows of a publication's part are read, which the day cuts (partDayBetween). */
const isDayRead = (query: Raw) => /app\.school_today\(\)::text/.test((query.strings ?? []).join('?'));
const holdAnswer = (query: Raw) => (isHold(query) ? (query.values![0] as string[]).map((id) => ({ id })) : undefined);
/** The read of the days the moving rows land on, for a row of the lesson that stays there (NO TWIN): sent only when a row changes day. */
const isStandingRead = (query: Raw) => /SELECT DISTINCT to_char\("date", 'YYYY-MM-DD'\)/.test((query.strings ?? []).join('?'));
/**
 * The statement that says what rows carry of their own day (rowsCarry: a vikarie, a room other than the lesson's, a note, a lesson log, the note to the substitute inside it), and the one
 * that says what hangs on them (dayOperationsOf). Each is told by what it reads; asked of the rows NO TWIN weighs and of the rows an edit takes, and of no row twice.
 */
const isCarryRead = (query: Raw) => /AS "roomChanged"/.test((query.strings ?? []).join('?'));
const isHangingRead = (query: Raw) => /FROM "LessonPupilMoves"/.test((query.strings ?? []).join('?'));
const OLD_ROOM = 'room-old';
const NEW_ROOM = 'room-new';
const OLD_TEACHER = 'teacher-old';
const NEW_TEACHER = 'teacher-new';

const before = { id: 'master', dayOfWeek: 2, teacherId: OLD_TEACHER, roomId: OLD_ROOM };
const after = {
  dayOfWeek: 3,
  startTime: time(10),
  endTime: time(11),
  roomId: NEW_ROOM,
  teacherId: NEW_TEACHER,
  coTeacherId: null,
  studentGroupId: 'group-7a',
  recurrence: 'ALL_WEEKS' as const,
  startDate: null,
  endDate: null,
};

function landing(overrides: Partial<PublishDaysContext> = {}): PublishDaysContext {
  return {
    breakDays: breakDaysOf([], '2026-10-01', '2026-12-31'),
    closuresByDate: closuresByDateOf([]),
    gradeOfGroup: new Map([['group-7a', 7]]),
    timezone: 'Europe/Stockholm',
    ...overrides,
  };
}

describe('propagateTemplateChange', () => {
  let tx: TxMock;
  beforeEach(() => {
    tx = createTxMock();
  });

  const run = (mode: 'update' | 'publish', context: PublishDaysContext = landing()) =>
    propagateTemplateChange(tx as unknown as PrismaClient, before, after, {
      timezone: 'Europe/Stockholm',
      schoolId: 'school',
      mode,
      range: { from: '2026-10-13', to: '2026-10-31' },
      landing: context,
      now: NOW,
    });

  it("'update' reads, writes and answers exactly as update() always did", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([{ id: 'r1', date: day('2026-10-13') }]);
    // NOW as in every other case here: on the real clock, a lesson moved to
    // 2026-10-14 10:00 has begun by that morning and is left as it was.
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, {
      timezone: 'Europe/Stockholm',
      schoolId: 'school',
      now: NOW,
    });
    expect(tx.calendarLesson.findMany.mock.calls[0]![0]).toEqual({
      where: expect.objectContaining({ masterLessonId: 'master', status: 'SCHEDULED' }),
      select: { id: true, date: true, roomId: true, movedFromDate: true, movedFromStartsAt: true, movedFromEndsAt: true, movedFromRoomId: true },
    });
    expect(tx.calendarLesson.findMany.mock.calls[0]![0].where).not.toHaveProperty('date');
    // The row is written with the others in one statement, and the room is the template's.
    const written = rowsWritten(tx);
    expect(written.roomId).toBe(NEW_ROOM);
    expect(written.rows).toEqual([{ id: 'r1', date: '2026-10-14', startsAt: expect.any(String), endsAt: expect.any(String) }]);
    // The LEAD: the old one goes and the new one is written, each in one statement, the new one only where there is no vikarie.
    const lead = statementsLike(tx, /CalendarLessonTeachers/);
    expect(lead.map(textOf).map((text) => text.trim().split(' ')[0])).toEqual(['DELETE', 'INSERT']);
    // The old lead goes, and the new one's own co-teacher assignment with it (a row has a person once); no row a vikarie holds is touched.
    expect(lead[0]!.values).toEqual([['r1'], 'teacher-new']);
    expect(textOf(lead[0]!)).toContain("x.\"role\" = 'SUBSTITUTE'");
    expect(textOf(lead[1]!)).toContain("x.\"role\" = 'SUBSTITUTE'");
    expect(result).toEqual({ moved: 1, removed: 0, cancelled: 0, movedIds: [], lostDayOperations: [], leftOpen: 0 });
  });

  it("'update' applies the avbokningar and activities in force to the days it moved a row onto (S7), when told the year", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'r1', date: day('2026-10-13') },
      { id: 'r2', date: day('2026-10-20') },
    ]);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, {
      timezone: 'Europe/Stockholm',
      schoolId: 'school',
      academicYearId: 'year',
      now: NOW,
    });
    // Tuesday 13 and 20 October, moved a day: onto the 14th and the 21st.
    expect(tx.cancellationBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { academicYearId: 'year', reversedAt: null, fromDate: { lte: day('2026-10-21') }, toDate: { gte: day('2026-10-14') } },
      }),
    );
  });

  describe("'update' with onlyDrift (an edit that moves nothing)", () => {
    // The lesson's clock is Tuesday 10:00-11:00 Stockholm time (08:00-09:00Z in October); a row on it agrees, a row an hour late has come apart.
    const same = { dayOfWeek: before.dayOfWeek, startTime: time(10), endTime: time(11), roomId: before.roomId, teacherId: before.teacherId };
    const agrees = { startsAt: new Date('2026-10-13T08:00:00.000Z'), endsAt: new Date('2026-10-13T09:00:00.000Z') };
    const late = { startsAt: new Date('2026-10-20T09:00:00.000Z'), endsAt: new Date('2026-10-20T10:00:00.000Z') };
    const drift = (rows: unknown[]) => {
      tx.calendarLesson.findMany.mockResolvedValue(rows);
      return propagateTemplateChange(tx as unknown as PrismaClient, before, { ...after, ...same }, { timezone: 'Europe/Stockholm', schoolId: 'school', now: NOW, onlyDrift: true });
    };

    it('writes and counts only the row whose clock is not the lesson\'s, and nothing when all of them agree', async () => {
      const result = await drift([
        { id: 'agrees', date: day('2026-10-13'), ...agrees },
        { id: 'late', date: day('2026-10-20'), ...late },
      ]);

      expect(result).toEqual({ moved: 1, removed: 0, cancelled: 0, movedIds: [], lostDayOperations: [], leftOpen: 0 });
      expect(rowsWritten(tx).rows).toEqual([{ id: 'late', date: '2026-10-20', startsAt: '2026-10-20T08:00:00.000Z', endsAt: '2026-10-20T09:00:00.000Z' }]);
      tx.$executeRaw.mockClear();
      await drift([{ id: 'agrees', date: day('2026-10-13'), ...agrees }]);
      expect(statementsLike(tx, /UPDATE "CalendarLessons" c/)).toEqual([]);
    });

    it('holds every row a new co-teacher is written on, though none of them moves: a vikarie or a register cannot come between the read and the write', async () => {
      tx.calendarLesson.findMany.mockResolvedValue([
        { id: 'r2', date: day('2026-10-20'), startsAt: new Date('2026-10-20T08:00:00.000Z'), endsAt: new Date('2026-10-20T09:00:00.000Z') },
        { id: 'r1', date: day('2026-10-13'), ...agrees },
      ]);
      await propagateTemplateChange(tx as unknown as PrismaClient, { ...before, coTeacherId: 'co-old' }, { ...after, ...same, coTeacherId: 'co-new' }, { timezone: 'Europe/Stockholm', schoolId: 'school', now: NOW, onlyDrift: true });
      expect((tx.$queryRaw.mock.calls as Array<[Raw]>).filter(([query]) => isHold(query)).map(([query]) => query.values)).toEqual([[['r1', 'r2']]]);
    });

    it('leaves a row moved for its date (movedFromDate) alone, and still carries back a row that came apart by itself', async () => {
      const result = await drift([
        { id: 'moved-by-hand', date: day('2026-10-13'), startsAt: new Date('2026-10-13T11:00:00.000Z'), endsAt: new Date('2026-10-13T12:00:00.000Z'), movedFromDate: day('2026-10-13') },
        { id: 'late', date: day('2026-10-20'), ...late },
      ]);

      expect(result.moved).toBe(1);
      expect(rowsWritten(tx).rows.map((row) => row.id)).toEqual(['late']);
      // Asked with the rows, in the read of them: no second statement, and no record of who moved it.
      expect(tx.calendarLesson.findMany.mock.calls[0]![0].select).toMatchObject({ movedFromDate: true });
      expect(tx.classTeacherChange.findMany).not.toHaveBeenCalled();
    });
  });

  it("'update' asks nothing of a row that stays on its day (a new teacher, a new hour)", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([{ id: 'r1', date: day('2026-10-13') }]);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, { ...after, dayOfWeek: before.dayOfWeek }, {
      timezone: 'Europe/Stockholm',
      schoolId: 'school',
      academicYearId: 'year',
      now: NOW,
    });
    expect(rowsWritten(tx).rows).toHaveLength(1);
    expect(tx.cancellationBatch.findMany).not.toHaveBeenCalled();
  });

  it("stamps `updatedAt` with the API's clock when the rows are written, as Prisma's update did, and not with the transaction's start: the calendar feed's SEQUENCE is made from it", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'r1', date: day('2026-10-13'), roomId: OLD_ROOM, note: null, teachers: [{ teacherId: OLD_TEACHER, role: 'LEAD' }], _count: NO_LOG },
    ]);
    for (const mode of ['update', 'publish'] as const) {
      tx.$executeRaw.mockClear();
      const began = Date.now();
      await run(mode);
      const ended = Date.now();
      const stamp = stampWritten(tx);
      // An ISO instant given by the caller (a `now()` in the SQL leaves no parameter, and the transaction's own start is older than the call).
      expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(new Date(stamp!).getTime()).toBeGreaterThanOrEqual(began);
      expect(new Date(stamp!).getTime()).toBeLessThanOrEqual(ended);
      expect(textOf(statementsLike(tx, /UPDATE "CalendarLessons" c/)[0]!)).not.toContain('now()');
    }
  });

  it("'update' applies nothing without the year, nor when no row moved", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([{ id: 'r1', date: day('2026-10-13') }]);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, { timezone: 'Europe/Stockholm', schoolId: 'school', now: NOW });
    tx.calendarLesson.findMany.mockResolvedValue([]);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, {
      timezone: 'Europe/Stockholm',
      schoolId: 'school',
      academicYearId: 'year',
      now: NOW,
    });
    expect(tx.cancellationBatch.findMany).not.toHaveBeenCalled();
  });

  it("'publish' asks only the rows inside the range", async () => {
    await run('publish');
    const between = { gte: day('2026-10-13'), lte: day('2026-10-31') };
    // A lesson moved for its date is the range's by the day it was moved from while that day is ahead, and by the day it stands on once it has passed (partDayOf).
    const today = { gte: expect.any(Date) };
    expect(tx.calendarLesson.findMany.mock.calls[0]![0].where.OR).toEqual([
      { movedFromDate: null, date: between },
      { movedFromDate: between, AND: [{ movedFromDate: today }] },
      { movedFromDate: { lt: expect.any(Date) }, date: between },
    ]);
  });

  it("'publish' leaves a room changed for the day, and a vikarie's lesson, as they are", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'kept-room', date: day('2026-10-13'), roomId: 'room-for-the-day', note: null, teachers: [{ teacherId: OLD_TEACHER, role: 'LEAD' }], _count: NO_LOG },
      { id: 'vikarie', date: day('2026-10-20'), roomId: OLD_ROOM, note: null, teachers: [{ teacherId: 'sub', role: 'SUBSTITUTE' }], _count: NO_LOG },
      { id: 'plain', date: day('2026-10-27'), roomId: OLD_ROOM, note: null, teachers: [{ teacherId: OLD_TEACHER, role: 'LEAD' }], _count: NO_LOG },
    ]);
    const result = await run('publish');
    const writes = Object.fromEntries(rowsWritten(tx).rows.map((row) => [row.id, row]));
    // A room somebody gave a row for a day is left (it does not follow the template's); the others go to the new room.
    expect(writes['kept-room']).toMatchObject({ follows: false });
    expect(writes['vikarie']).toMatchObject({ follows: true, date: '2026-10-21' });
    expect(writes['plain']).toMatchObject({ follows: true });
    expect(rowsWritten(tx).roomId).toBe(NEW_ROOM);
    // The LEAD moves on the two rows whose LEAD was the old teacher, never beside a vikarie: one statement removes them, one writes the new lead on both.
    const [removed, written] = statementsLike(tx, /CalendarLessonTeachers/);
    expect(textOf(removed!)).toContain('DELETE FROM "CalendarLessonTeachers"');
    expect(removed!.values).toEqual([['kept-room', 'plain']]);
    expect(textOf(written!)).toContain('INSERT INTO "CalendarLessonTeachers"');
    expect(written!.values).toEqual(expect.arrayContaining([['kept-room', 'plain']]));
    expect(result).toMatchObject({ moved: 3, removed: 0, movedIds: ['kept-room', 'vikarie', 'plain'] });
  });

  it("'publish' removes a row that would land on a lov, and reports what the school did on it", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'onto-lov', date: day('2026-10-27'), roomId: OLD_ROOM, note: 'Ta med gympakläder', teachers: [{ teacherId: 'sub', role: 'SUBSTITUTE' }], _count: NO_LOG },
    ]);
    const result = await run(
      'publish',
      landing({ breakDays: breakDaysOf([{ startDate: day('2026-10-26'), endDate: day('2026-10-30'), minGradeLevel: null, maxGradeLevel: null }], '2026-10-01', '2026-12-31') }),
    );
    expect(statementsLike(tx, /UPDATE "CalendarLessons" c/)).toEqual([]);
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['onto-lov'] } } });
    expect(result.lostDayOperations).toEqual([
      { calendarLessonId: 'onto-lov', date: '2026-10-27', substitute: true, roomChanged: false, note: true, lessonLog: false, ...NO_HANGING },
    ]);
  });

  it("'publish' names a removed row that only carried a lesson log or a note to the substitute (Lektionslogg)", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'homework', date: day('2026-10-27'), roomId: OLD_ROOM, note: null, teachers: [], _count: { lessonLogs: 1 } },
      { id: 'note', date: day('2026-10-28'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'nothing', date: day('2026-10-29'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
    ]);
    // The publisher learns that 'note' has a note, and nothing of what it says.
    tx.$queryRaw.mockImplementation(async (query: Raw) => holdAnswer(query) ?? [{ id: 'note' }]);
    const result = await run(
      'publish',
      landing({ breakDays: breakDaysOf([{ startDate: day('2026-10-26'), endDate: day('2026-10-30'), minGradeLevel: null, maxGradeLevel: null }], '2026-10-01', '2026-12-31') }),
    );
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['homework', 'note', 'nothing'] } } });
    expect(result.lostDayOperations).toEqual([
      { calendarLessonId: 'homework', date: '2026-10-27', substitute: false, roomChanged: false, note: false, lessonLog: true, ...NO_HANGING },
      { calendarLessonId: 'note', date: '2026-10-28', substitute: false, roomChanged: false, note: false, lessonLog: true, ...NO_HANGING },
    ]);
    // Asked once for the notes and once for what else hangs on the rows, for the rows about to go, before they go (the rows are held first: one statement more).
    const asks = tx.$queryRaw.mock.calls.map((call, index) => ({ query: call[0] as Raw, order: tx.$queryRaw.mock.invocationCallOrder[index]! })).filter((ask) => !isHold(ask.query) && !isKeptOffRead(ask.query) && !isDayRead(ask.query));
    expect(asks).toHaveLength(2);
    expect([asks[0]!.query.strings!.join('?'), asks[0]!.query.values]).toEqual([
      'SELECT id FROM app.substitute_noted_lessons(?::uuid[]) AS id',
      [['homework', 'note', 'nothing']],
    ]);
    expect(asks[1]!.order).toBeLessThan(tx.calendarLesson.deleteMany.mock.invocationCallOrder[0]!);
  });

  it("'publish' names a removed row that only carried a pupil moved there, a decision about a teacher's absence or a question to the colleagues that still waits", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'moved', date: day('2026-10-27'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'absence', date: day('2026-10-28'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'asked', date: day('2026-10-29'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'nothing', date: day('2026-10-30'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'dayMoved', date: day('2026-10-29'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
    ]);
    tx.$queryRaw.mockImplementation(async (query: Raw) =>
      holdAnswer(query) ??
      (/dayOperations|LessonPupilMoves/.test(query.strings!.join('?'))
        ? [
            { id: 'moved', pupilMove: true, absenceCover: false, coverRequest: false },
            { id: 'absence', pupilMove: false, absenceCover: true, coverRequest: false },
            { id: 'asked', pupilMove: false, absenceCover: false, coverRequest: true },
            { id: 'nothing', pupilMove: false, absenceCover: false, coverRequest: false },
            { id: 'dayMoved', pupilMove: false, absenceCover: false, coverRequest: false, dayMoved: true },
          ]
        : []),
    );
    const result = await run(
      'publish',
      landing({ breakDays: breakDaysOf([{ startDate: day('2026-10-26'), endDate: day('2026-10-30'), minGradeLevel: null, maxGradeLevel: null }], '2026-10-01', '2026-12-31') }),
    );
    expect(result.lostDayOperations.map((operation) => [operation.calendarLessonId, operation.pupilMove, operation.absenceCover, operation.coverRequest])).toEqual([
      ['moved', true, false, false],
      ['absence', false, true, false],
      ['asked', false, false, true],
      ['dayMoved', false, false, false],
    ]);
    expect(result.lostDayOperations.find((operation) => operation.calendarLessonId === 'dayMoved')?.dayMoved).toBe(true);
  });

  it("'publish' asks no note when no row goes", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'stays', date: day('2026-10-13'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
    ]);
    await run('publish', landing({}));
    expect(tx.calendarLesson.deleteMany).not.toHaveBeenCalled();
    // Nothing is asked of the notes or of what hangs on a row: the one row is held, and the day it moves to is asked for a row of the lesson that stays there (NO TWIN).
    expect((tx.$queryRaw.mock.calls as Array<[Raw]>).filter(([query]) => !isHold(query) && !isStandingRead(query) && !isKeptOffRead(query) && !isDayRead(query))).toEqual([]);
  });

  it("'publish' writes a row that lands on the teacher's closure CANCELLED, as materialisation would", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'closed', date: day('2026-10-13'), roomId: OLD_ROOM, note: null, teachers: [{ teacherId: OLD_TEACHER, role: 'LEAD' }], _count: NO_LOG },
    ]);
    const result = await run(
      'publish',
      landing({
        closuresByDate: closuresByDateOf([
          {
            resourceType: 'TEACHER',
            userId: NEW_TEACHER,
            roomId: null,
            studentGroupId: null,
            minGradeLevel: null,
            maxGradeLevel: null,
            date: day('2026-10-14'),
            startTime: time(0),
            endTime: time(23, 59),
          },
        ]),
      }),
    );
    expect(rowsWritten(tx).rows[0]).toMatchObject({ cause: 'TEACHER_UNAVAILABLE', note: PUBLISH_NOTE_TEACHER_UNAVAILABLE });
    expect(textOf(statementsLike(tx, /UPDATE "CalendarLessons" c/)[0]!)).toContain(`'CANCELLED'::"LessonStatus"`);
    expect(result.cancelled).toBe(1);
  });

  it("'publish' shifts from the row's own weekday, so a row an earlier publish moved is not moved again", async () => {
    // The snapshot says Tuesday, the template Wednesday; the 10-21 row already
    // stands on Wednesday (an earlier, shorter publish carried it there).
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'tue', date: day('2026-10-20'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'already-wed', date: day('2026-10-21'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
    ]);
    await run('publish');
    const dates = Object.fromEntries(rowsWritten(tx).rows.map((row) => [row.id, row.date]));
    expect(dates).toEqual({ tue: '2026-10-21', 'already-wed': '2026-10-21' });
  });

  it("'publish' never lands a row outside the range: a weekday move across either edge removes it", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      // Thursday 15 Oct → Monday 12 Oct, before the range's Tuesday start.
      { id: 'across-from', date: day('2026-10-15'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      // Monday 26 Oct → Thursday 29 Oct, after the range's Wednesday end.
      { id: 'across-to', date: day('2026-10-26'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
    ]);
    const result = await propagateTemplateChange(
      tx as unknown as PrismaClient,
      { ...before, dayOfWeek: 4 },
      { ...after, dayOfWeek: 1 },
      { timezone: 'Europe/Stockholm', schoolId: 'school', mode: 'publish', range: { from: '2026-10-13', to: '2026-10-28' }, landing: landing(), now: NOW },
    );
    // across-from lands on Mon 12 Oct; across-to on Mon 26 Oct, inside.
    expect(result).toMatchObject({ moved: 1, removed: 1, movedIds: ['across-to'] });
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['across-from'] } } });

    tx = createTxMock();
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'across-to', date: day('2026-10-26'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
    ]);
    const forward = await propagateTemplateChange(
      tx as unknown as PrismaClient,
      { ...before, dayOfWeek: 1 },
      { ...after, dayOfWeek: 4 },
      { timezone: 'Europe/Stockholm', schoolId: 'school', mode: 'publish', range: { from: '2026-10-13', to: '2026-10-28' }, landing: landing(), now: NOW },
    );
    expect(forward).toMatchObject({ moved: 0, removed: 1 });
    expect(statementsLike(tx, /UPDATE "CalendarLessons" c/)).toEqual([]);
  });

  it("'publish' never carries a row into the past", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      // Tuesday 13 Oct 08:00 → Wednesday is ahead, but a Monday move would not be.
      { id: 'r', date: day('2026-10-13'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
    ]);
    const result = await propagateTemplateChange(
      tx as unknown as PrismaClient,
      before,
      { ...after, dayOfWeek: 1, startTime: time(7) },
      { timezone: 'Europe/Stockholm', schoolId: 'school', mode: 'publish', landing: landing(), now: NOW },
    );
    expect(result).toMatchObject({ moved: 0, removed: 1 });
  });
});

describe('propagateTemplateChange, an edit that moves nothing (onlyDrift): what it writes and what it takes (g551)', () => {
  // The lesson stands on Tuesdays 10:00-11:00 Stockholm time (08:00-09:00Z in October). A row agrees when its clock is that, and has come apart when it is not.
  const lesson = { ...after, dayOfWeek: before.dayOfWeek, startTime: time(10), endTime: time(11), roomId: before.roomId, teacherId: before.teacherId };
  const at = (date: string, from: string, to: string) => ({ date: day(date), startsAt: new Date(`${date}T${from}:00.000Z`), endsAt: new Date(`${date}T${to}:00.000Z`) });
  const run = async (rows: unknown[], over: { roomId?: string; recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS' } = {}) => {
    const tx = createTxMock();
    tx.calendarLesson.findMany.mockResolvedValue(rows);
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, { ...lesson, ...over }, { timezone: 'Europe/Stockholm', schoolId: 'school', now: NOW, onlyDrift: true });
    return { tx, result };
  };

  it('carries back a row whose START differs and whose end does not, and a row whose END differs and whose start does not', async () => {
    const { tx, result } = await run([
      { id: 'starts-late', ...at('2026-10-13', '09:00', '09:00') },
      { id: 'ends-late', ...at('2026-10-20', '08:00', '10:00') },
      { id: 'agrees', ...at('2026-10-13', '08:00', '09:00') },
    ]);

    expect(result.moved).toBe(2);
    expect(rowsWritten(tx).rows.map((row) => row.id)).toEqual(['starts-late', 'ends-late']);
  });

  it('leaves the room of the row it carries back: a room somebody gave the day is no drift, and neither is it undone with the clock', async () => {
    const { tx } = await run([{ id: 'late-with-own-room', roomId: 'room-for-the-day', ...at('2026-10-13', '09:00', '10:00') }], { roomId: NEW_ROOM });

    expect(rowsWritten(tx).rows.map((row) => row.id)).toEqual(['late-with-own-room']);
    // The room is left as it stands: the statement keeps the row's own and is given no room of the template's.
    expect(rowsWritten(tx).roomId).toBeUndefined();
    expect(textOf(statementsLike(tx, /UPDATE "CalendarLessons" c/)[0]!)).toContain('"roomId" = c."roomId"');
  });

  it('takes, and counts, a row that no longer stands on the lesson\'s weeks (its week is not an odd one), and writes nothing for the rows that do', async () => {
    // 2026-10-13 is in ISO week 42 (even), 2026-10-20 in week 43 (odd).
    const { tx, result } = await run(
      [
        { id: 'even-week', ...at('2026-10-13', '08:00', '09:00') },
        { id: 'odd-week', ...at('2026-10-20', '08:00', '09:00') },
      ],
      { recurrence: 'ODD_WEEKS' },
    );

    expect(result).toMatchObject({ moved: 0, removed: 1 });
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['even-week'] } } });
    expect(statementsLike(tx, /UPDATE "CalendarLessons" c/)).toEqual([]);
  });
});

describe('propagateTemplateChange, the set statements (E9, satserna per rad): what is sent and what is left out', () => {
  let tx: TxMock;
  beforeEach(() => {
    tx = createTxMock();
  });
  const options = (mode: 'update' | 'publish') => ({ timezone: 'Europe/Stockholm', schoolId: 'school', mode, range: { from: '2026-10-13', to: '2026-10-31' }, landing: landing(), now: NOW });
  const publishRow = (id: string, date: string, teachers: Array<{ teacherId: string; role: string }>) => ({ id, date: day(date), roomId: OLD_ROOM, note: null, teachers, _count: NO_LOG });

  it('sends nothing to the rows when there is no row to write: not an UPDATE, not a DELETE and not an INSERT, not even with empty arrays (every edit of an unpublished lesson passes here)', async () => {
    for (const mode of ['update', 'publish'] as const) {
      tx.$executeRaw.mockClear();
      tx.calendarLesson.findMany.mockResolvedValue([]);
      await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options(mode));
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    }
  });

  it("'publish' writes no statement for the LEAD when every row has another lead given for its day, or when the teacher is the same, however the rows move", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([publishRow('r1', '2026-10-13', [{ teacherId: 'somebody-else', role: 'LEAD' }]), publishRow('r2', '2026-10-20', [{ teacherId: 'somebody-else', role: 'LEAD' }])]);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options('publish'));
    expect(rowsWritten(tx).rows.map((row) => row.id)).toEqual(['r1', 'r2']);
    expect(statementsLike(tx, /CalendarLessonTeachers/)).toEqual([]);

    tx.$executeRaw.mockClear();
    tx.calendarLesson.findMany.mockResolvedValue([publishRow('r1', '2026-10-13', [{ teacherId: OLD_TEACHER, role: 'LEAD' }])]);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, { ...after, teacherId: OLD_TEACHER }, options('publish'));
    expect(rowsWritten(tx).rows).toHaveLength(1);
    expect(statementsLike(tx, /CalendarLessonTeachers/)).toEqual([]);
  });

  it("'publish' never writes a LEAD on a row a vikarie holds: not on a row that still carries its old LEAD beside the vikarie (rows written before assignSubstitute replaced them), and not when the template had no teacher", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      publishRow('old-lead-and-vikarie', '2026-10-13', [{ teacherId: OLD_TEACHER, role: 'LEAD' }, { teacherId: 'sub', role: 'SUBSTITUTE' }]),
      publishRow('plain', '2026-10-20', [{ teacherId: OLD_TEACHER, role: 'LEAD' }]),
    ]);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options('publish'));
    const [removed, written] = statementsLike(tx, /CalendarLessonTeachers/);
    expect(removed!.values).toEqual([['plain']]);
    expect(written!.values).toEqual(expect.arrayContaining([['plain']]));

    tx.$executeRaw.mockClear();
    tx.calendarLesson.findMany.mockResolvedValue([
      publishRow('vikarie-only', '2026-10-13', [{ teacherId: 'sub', role: 'SUBSTITUTE' }]),
      publishRow('empty', '2026-10-20', []),
    ]);
    await propagateTemplateChange(tx as unknown as PrismaClient, { ...before, teacherId: null }, after, options('publish'));
    const [removedNone, writtenNone] = statementsLike(tx, /CalendarLessonTeachers/);
    expect(removedNone!.values).toEqual([['empty']]);
    expect(writtenNone!.values).toEqual(expect.arrayContaining([['empty']]));
  });

  it("'publish' gives the new lead to a row where that teacher stood as co-teacher, and takes that assignment off first: the row has the person once, and a lead", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      publishRow('assistant', '2026-10-13', [{ teacherId: OLD_TEACHER, role: 'LEAD' }, { teacherId: NEW_TEACHER, role: 'ASSISTANT' }]),
      publishRow('plain', '2026-10-20', [{ teacherId: OLD_TEACHER, role: 'LEAD' }]),
    ]);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options('publish'));
    const [unassisted, removed, written] = statementsLike(tx, /CalendarLessonTeachers/);
    expect(unassisted!.values).toEqual([['assistant'], [NEW_TEACHER]]);
    expect(removed!.values).toEqual([['assistant', 'plain']]);
    expect(written!.values).toEqual(expect.arrayContaining([['assistant', 'plain'], [NEW_TEACHER, NEW_TEACHER]]));
  });

  it("writes a set of more rows than WRITE_CHUNK in statements of at most 5 000 rows, and every row once (a lesson never has so many: the bound is not a batch size)", async () => {
    // One row a week, every one a Tuesday: rows of one lesson on one day would be twins, and all but one would be taken (NO TWIN).
    const rows = Array.from({ length: 5001 }, (_, index) => ({ id: `row-${index}`, date: new Date(day('2026-10-13').getTime() + index * 7 * 86_400_000) }));
    tx.calendarLesson.findMany.mockResolvedValue(rows);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, { timezone: 'Europe/Stockholm', schoolId: 'school', now: NOW });
    const updates = statementsLike(tx, /UPDATE "CalendarLessons" c/);
    expect(updates.map((query) => (query.values.find(Array.isArray) as string[]).length)).toEqual([5000, 1]);
    const written = updates.flatMap((query) => query.values.find(Array.isArray) as string[]);
    expect(new Set(written).size).toBe(5001);
    // The LEAD of the same rows: the old one goes and the new one is written, in two statements each, and no row is left out of either.
    const deleted = statementsLike(tx, /DELETE FROM "CalendarLessonTeachers"/).flatMap((query) => query.values.find(Array.isArray) as string[]);
    const inserted = statementsLike(tx, /INSERT INTO "CalendarLessonTeachers"/).flatMap((query) => query.values.filter(Array.isArray).flat() as string[]);
    expect(new Set(deleted).size).toBe(5001);
    expect(new Set(inserted).size).toBe(5001);
  });
});

describe('propagateTemplateChange, the rows it writes or takes are held first, in id order (E9, g558 L-3, L-4)', () => {
  let tx: TxMock;
  beforeEach(() => {
    tx = createTxMock();
  });
  const options = (mode: 'update' | 'publish', landingContext: PublishDaysContext = landing()) => ({ timezone: 'Europe/Stockholm', schoolId: 'school', mode, range: { from: '2026-10-13', to: '2026-10-31' }, landing: landingContext, now: NOW });
  const publishRow = (id: string, date: string, teachers: Array<{ teacherId: string; role: string }> = [{ teacherId: OLD_TEACHER, role: 'LEAD' }]) => ({ id, date: day(date), roomId: OLD_ROOM, note: null, teachers, _count: NO_LOG });
  const holds = () => (tx.$queryRaw.mock.calls as Array<[Raw]>).map(([query], index) => ({ query, order: tx.$queryRaw.mock.invocationCallOrder[index]! })).filter((call) => isHold(call.query));
  /** The database has every row but the ones named: they are gone when the rows are held. */
  const without = (...gone: string[]) => tx.$queryRaw.mockImplementation(async (query: Raw) => (isHold(query) ? (query.values![0] as string[]).filter((id) => !gone.includes(id)).map((id) => ({ id })) : []));

  it('holds the rows in ONE statement, ascending by id and ORDER BY id, before the first of them is written, whatever order they were read in (the order of a lock is the order a deadlock needs another writer not to take)', async () => {
    for (const mode of ['update', 'publish'] as const) {
      tx.$queryRaw.mockClear();
      tx.$executeRaw.mockClear();
      tx.calendarLesson.findMany.mockResolvedValue([
        publishRow('r3', '2026-10-13'),
        publishRow('r1', '2026-10-20'),
        publishRow('r2', '2026-10-27'),
      ]);
      await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options(mode));
      const [hold, ...others] = holds();
      expect(others).toEqual([]);
      expect(hold!.query.strings!.join('?').replace(/\s+/g, ' ').trim()).toBe(
        'SELECT "id" FROM "CalendarLessons" WHERE "id" = ANY(?::uuid[]) ORDER BY "id" FOR NO KEY UPDATE',
      );
      expect(hold!.query.values).toEqual([['r1', 'r2', 'r3']]);
      expect(hold!.order).toBeLessThan(Math.min(...tx.$executeRaw.mock.invocationCallOrder));
      // And the rows are written in the order they were read: the lock, not the write, is what puts them in id order.
      expect(rowsWritten(tx).rows.map((row) => row.id)).toEqual(['r3', 'r1', 'r2']);
    }
  });

  it('holds the rows it is to take together with the rows it is to write, in the one statement, and takes them after', async () => {
    // The range ends on the 19th: the row of the 13th lands on the 14th and is moved, the rows of the 20th and the 27th would land outside it and are taken.
    tx.calendarLesson.findMany.mockResolvedValue([publishRow('b-taken', '2026-10-27'), publishRow('a-moved', '2026-10-13'), publishRow('c-taken', '2026-10-20')]);
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, { ...options('publish'), range: { from: '2026-10-13', to: '2026-10-19' } });
    expect(result).toMatchObject({ moved: 1, removed: 2 });
    expect(holds()).toHaveLength(1);
    expect(holds()[0]!.query.values).toEqual([['a-moved', 'b-taken', 'c-taken']]);
    expect(holds()[0]!.order).toBeLessThan(tx.calendarLesson.deleteMany.mock.invocationCallOrder[0]!);
  });

  it('holds nothing when there is nothing to write or take (every edit of an unpublished lesson passes here)', async () => {
    for (const mode of ['update', 'publish'] as const) {
      tx.calendarLesson.findMany.mockResolvedValue([]);
      await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options(mode));
    }
    expect(holds()).toEqual([]);
  });

  it('holds a lesson of ONE row too, and a single row that is gone is neither written nor counted (a hold that is skipped for the smallest set forgets exactly the lesson with one row left)', async () => {
    for (const mode of ['update', 'publish'] as const) {
      tx.$queryRaw.mockClear();
      tx.$executeRaw.mockClear();
      tx.calendarLesson.findMany.mockResolvedValue([publishRow('only', '2026-10-13')]);
      await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options(mode));
      expect(holds().map((call) => call.query.values)).toEqual([[['only']]]);
    }
    for (const mode of ['update', 'publish'] as const) {
      tx.$executeRaw.mockClear();
      without('only');
      tx.calendarLesson.findMany.mockResolvedValue([publishRow('only', '2026-10-13')]);
      const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options(mode));
      expect(result).toMatchObject({ moved: 0, removed: 0, cancelled: 0 });
      expect(statementsLike(tx, /UPDATE "CalendarLessons" c/)).toEqual([]);
      expect(statementsLike(tx, /CalendarLessonTeachers/)).toEqual([]);
    }
  });

  it("a row somebody removed after it was read is not written, not given a lead and not counted: the others are written as they were ('update')", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([{ id: 'r1', date: day('2026-10-13') }, { id: 'r2', date: day('2026-10-20') }, { id: 'r3', date: day('2026-10-27') }]);
    without('r2');
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, { timezone: 'Europe/Stockholm', schoolId: 'school', now: NOW });
    expect(result).toEqual({ moved: 2, removed: 0, cancelled: 0, movedIds: [], lostDayOperations: [], leftOpen: 0 });
    expect(rowsWritten(tx).rows.map((row) => row.id)).toEqual(['r1', 'r3']);
    const [removedLead, createdLead] = statementsLike(tx, /CalendarLessonTeachers/);
    expect(removedLead!.values).toEqual([['r1', 'r3'], 'teacher-new']);
    expect(createdLead!.values).toEqual(expect.arrayContaining([['r1', 'r3']]));
  });

  it("... and in 'publish' the same: the ids it answers, the rows it cancels and the LEAD it writes leave the row out", async () => {
    // r2's teacher is closed that day (written CANCELLED, counted), and the row is gone.
    const closed = landing({
      closuresByDate: closuresByDateOf([{ resourceType: 'TEACHER', userId: NEW_TEACHER, roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, date: day('2026-10-21'), startTime: time(0), endTime: time(23) }]),
    });
    tx.calendarLesson.findMany.mockResolvedValue([publishRow('r1', '2026-10-13'), publishRow('r2', '2026-10-20'), publishRow('r3', '2026-10-27')]);
    without('r2');
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options('publish', closed));
    expect(result).toMatchObject({ moved: 2, removed: 0, cancelled: 0 });
    expect([...result.movedIds].sort()).toEqual(['r1', 'r3']);
    expect(rowsWritten(tx).rows.map((row) => row.id)).toEqual(['r1', 'r3']);
    expect(statementsLike(tx, /DELETE FROM "CalendarLessonTeachers"/)[0]!.values).toEqual([['r1', 'r3']]);
    // The new LEAD is written for the rows that are there: an INSERT on the row that is gone would be a foreign key's refusal (23503), a 500.
    expect(statementsLike(tx, /INSERT INTO "CalendarLessonTeachers"/)[0]!.values).toEqual(expect.arrayContaining([['r1', 'r3']]));
    expect(JSON.stringify(statementsLike(tx, /CalendarLessonTeachers/).map((query) => query.values))).not.toContain('r2');

    // The same change with the row there: it is counted, cancelled and given its lead.
    tx.$queryRaw.mockReset();
    tx.$executeRaw.mockClear();
    tx.$queryRaw.mockImplementation(async (query: Raw) => holdAnswer(query) ?? []);
    const whole = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options('publish', closed));
    expect(whole).toMatchObject({ moved: 3, cancelled: 1 });
    expect([...whole.movedIds].sort()).toEqual(['r1', 'r2', 'r3']);
  });

  it('a row somebody removed after it was read, that was to be taken, is not taken and not counted as removed, and what it carried is not reported', async () => {
    const lov = landing({ breakDays: breakDaysOf([{ startDate: day('2026-10-26'), endDate: day('2026-10-30'), minGradeLevel: null, maxGradeLevel: null }], '2026-10-01', '2026-12-31') });
    tx.calendarLesson.findMany.mockResolvedValue([publishRow('homework', '2026-10-27'), publishRow('gone', '2026-10-28'), publishRow('nothing', '2026-10-29')]);
    tx.$queryRaw.mockImplementation(async (query: Raw) => {
      if (isHold(query)) return (query.values![0] as string[]).filter((id) => id !== 'gone').map((id) => ({ id }));
      return /substitute_noted_lessons/.test(query.strings!.join('?')) ? [{ id: 'homework' }, { id: 'gone' }] : [];
    });
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options('publish', lov));
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['homework', 'nothing'] } } });
    expect(result.removed).toBe(2);
    expect(result.lostDayOperations.map((operation) => operation.calendarLessonId)).toEqual(['homework']);
    // What is asked of the rows that go is asked of the rows that are still there.
    const asked = (tx.$queryRaw.mock.calls as Array<[Raw]>).map(([query]) => query).find((query) => /substitute_noted_lessons/.test(query.strings!.join('?')))!;
    expect(asked.values).toEqual([['homework', 'nothing']]);
  });

  it('holds a set of more rows than WRITE_CHUNK in statements of at most 5 000 ids, each chunk ascending and the chunks after one another (so the whole is in id order)', async () => {
    const rows = Array.from({ length: 5001 }, (_, index) => ({ id: `row-${String(index).padStart(5, '0')}`, date: day('2026-10-13') })).reverse();
    tx.calendarLesson.findMany.mockResolvedValue(rows);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, { timezone: 'Europe/Stockholm', schoolId: 'school', now: NOW });
    const asked = holds().map((call) => call.query.values![0] as string[]);
    expect(asked.map((ids) => ids.length)).toEqual([5000, 1]);
    const all = asked.flat();
    expect(all).toEqual([...all].sort());
    expect(new Set(all).size).toBe(5001);
  });
});

describe('propagateTemplateChange, no row lands beside a row of the lesson that stays (NO TWIN, g637 MEDEL 1)', () => {
  let tx: TxMock;
  beforeEach(() => {
    tx = createTxMock();
  });
  /** The database has every row it is asked to hold, and a row of the lesson that stays on each of `standing`. */
  const standingOn = (...standing: string[]) =>
    tx.$queryRaw.mockImplementation(async (query: Raw) => holdAnswer(query) ?? (isStandingRead(query) ? standing.map((date) => ({ date })) : []));
  const updateOptions = { timezone: 'Europe/Stockholm', schoolId: 'school', now: NOW };
  const publishOptions = { ...updateOptions, mode: 'publish' as const, range: { from: '2026-10-13', to: '2026-10-31' }, landing: landing() };
  const publishRow = (id: string, date: string, teachers: Array<{ teacherId: string; role: string }> = [{ teacherId: OLD_TEACHER, role: 'LEAD' }]) => ({ id, date: day(date), roomId: OLD_ROOM, note: null, teachers, _count: NO_LOG });
  const standingReads = () => (tx.$queryRaw.mock.calls as Array<[Raw]>).map(([query]) => query).filter(isStandingRead);
  const writtenIds = () => statementsLike(tx, /UPDATE "CalendarLessons" c/).flatMap((query) => query.values.find(Array.isArray) as string[]);

  it("'update': a row that would land on a day where a row of the lesson stays is taken, not moved, and counted with the taken; the others move", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'twin', date: day('2026-10-13') },
      { id: 'moves', date: day('2026-10-20') },
    ]);
    standingOn('2026-10-14');
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, updateOptions);
    expect(writtenIds()).toEqual(['moves']);
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['twin'] } } });
    expect([result.moved, result.removed]).toEqual([1, 1]);
    // The new lead is written on the row that moved only.
    const deleted = statementsLike(tx, /DELETE FROM "CalendarLessonTeachers"/).flatMap((query) => query.values.find(Array.isArray) as string[]);
    expect(deleted).toEqual(['moves']);
    // One read: the lesson, the rows that leave their days (none of which stays where it is), the days they land on and the times.
    expect(standingReads().map((query) => query.values)).toEqual([['master', ['twin', 'moves'], ['2026-10-14', '2026-10-21'], ['2026-10-14T08:00:00.000Z', '2026-10-21T08:00:00.000Z']]]);
  });

  it("'update': a change that moves no row to another day asks nothing (a new hour, a new teacher)", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([{ id: 'r1', date: day('2026-10-13') }]);
    standingOn('2026-10-13');
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, { ...after, dayOfWeek: before.dayOfWeek }, updateOptions);
    expect(standingReads()).toEqual([]);
    expect(writtenIds()).toEqual(['r1']);
    expect([result.moved, result.removed]).toEqual([1, 0]);
  });

  it("'update': a row that is taken for another reason (into the past) is among the rows that leave their day, and the twin read is not sent for it", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'past', date: day('2026-10-12') },
      { id: 'moves', date: day('2026-10-19') },
    ]);
    standingOn();
    // Monday to Sunday the day before: 2026-10-12 lands on 2026-10-11, behind NOW.
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, { ...before, dayOfWeek: 1 }, { ...after, dayOfWeek: 0 }, updateOptions);
    expect(result.removed).toBe(1);
    expect(standingReads().map((query) => query.values)).toEqual([['master', ['moves', 'past'], ['2026-10-18'], ['2026-10-18T08:00:00.000Z']]]);
  });

  it("'publish': the row taken says what it carried, as every row the publication takes does (PUB_DAY_OPS_LOST)", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      publishRow('twin', '2026-10-13', [{ teacherId: 'vikarie', role: 'SUBSTITUTE' }]),
      publishRow('moves', '2026-10-20'),
    ]);
    standingOn('2026-10-14');
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, publishOptions);
    expect(writtenIds()).toEqual(['moves']);
    expect(result.movedIds).toEqual(['moves']);
    expect([result.moved, result.removed]).toEqual([1, 1]);
    expect(result.lostDayOperations.map((operation) => [operation.calendarLessonId, operation.date, operation.substitute])).toEqual([['twin', '2026-10-13', true]]);
  });

  it("'publish': a row already on the lesson's day stays and is the day's row; a row of the same week coming from another day is taken", async () => {
    // A week that held two rows of the lesson (Tuesday and Thursday): both are to be on Wednesday.
    tx.calendarLesson.findMany.mockResolvedValue([publishRow('thursday', '2026-10-15'), publishRow('tuesday', '2026-10-13'), publishRow('wednesday', '2026-10-21')]);
    // Nothing of the lesson stands on 2026-10-14 besides what moves there: the row that stood earlier (Tuesday) keeps the day.
    standingOn();
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, publishOptions);
    expect(writtenIds().sort()).toEqual(['tuesday', 'wednesday']);
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['thursday'] } } });
    expect([result.moved, result.removed]).toEqual([2, 1]);
    // The lead is rewritten on the rows that stay in the calendar, not on the one taken.
    const leads = statementsLike(tx, /DELETE FROM "CalendarLessonTeachers"/).flatMap((query) => query.values.find(Array.isArray) as string[]);
    expect(leads.sort()).toEqual(['tuesday', 'wednesday']);
    // The row on the lesson's own day does not leave it: it is not among the rows that leave theirs, and its day is not asked.
    const [lesson, leaving, days] = standingReads()[0]!.values as [string, string[], string[]];
    expect([standingReads().length, lesson, leaving, days]).toEqual([1, 'master', ['thursday', 'tuesday'], ['2026-10-14']]);
  });

  /**
   * What the database answers: a row of the lesson that stays on each of `standing`; of the rows it is asked what they carry (rowsCarry), those named in `carries` carry that and the
   * rest carry nothing (every row asked of is there, as in a database); of the rows it is asked what hangs on them (dayOperationsOf), `hanging`.
   */
  type Carries = Partial<{ substitute: boolean; roomChanged: boolean; note: boolean; lessonLog: boolean }>;
  const databaseAnswers = (carries: Record<string, Carries> = {}, standing: string[] = [], hanging: Array<Record<string, unknown>> = []) =>
    tx.$queryRaw.mockImplementation(async (query: Raw) => {
      if (holdAnswer(query)) return holdAnswer(query);
      if (isStandingRead(query)) return standing.map((date) => ({ date }));
      if (isCarryRead(query)) {
        const asked = (query.values ?? []).filter(Array.isArray).at(-1) as string[];
        return asked.map((id) => ({ id, substitute: false, roomChanged: false, note: false, lessonLog: false, ...carries[id] }));
      }
      if (isHangingRead(query)) return hanging;
      return [];
    });
  const carryReads = () => (tx.$queryRaw.mock.calls as Array<[Raw]>).map(([query]) => query).filter(isCarryRead);
  const hangingReads = () => (tx.$queryRaw.mock.calls as Array<[Raw]>).map(([query]) => query).filter(isHangingRead);
  /** The ids a read was asked of: the last list among its values (`= ANY(...)`). */
  const askedOf = (query: Raw) => (query.values ?? []).filter(Array.isArray).at(-1);

  it("'update': of two rows of one day (what the old code could write) the one with a vikarie keeps it, though the other has the lower id; the weights are asked of the rows that compete, in one statement", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'plain', date: day('2026-10-13') },
      { id: 'vikarie', date: day('2026-10-13') },
      { id: 'alone', date: day('2026-10-20') },
    ]);
    databaseAnswers({ vikarie: { substitute: true } });
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, updateOptions);
    expect(writtenIds().sort()).toEqual(['alone', 'vikarie']);
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['plain'] } } });
    expect([result.moved, result.removed]).toEqual([2, 1]);
    expect(carryReads().map(askedOf)).toEqual([['plain', 'vikarie']]);
  });

  it("'update': weighs no row that does not compete for a day: not the rows that merely move, and not rows that land on a day a row stays on (they are read once, as the rows taken)", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'twin', date: day('2026-10-13') },
      { id: 'moves', date: day('2026-10-20') },
    ]);
    databaseAnswers({}, ['2026-10-14']);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, updateOptions);
    expect(carryReads().map(askedOf)).toEqual([['twin']]);
    // Two rows of one day that land on a day a row stays on: both are taken whatever they carry, and no weight is asked.
    tx.$queryRaw.mockClear();
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'one', date: day('2026-10-13') },
      { id: 'two', date: day('2026-10-13') },
    ]);
    databaseAnswers({ one: { substitute: true, note: true } }, ['2026-10-14']);
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, updateOptions);
    expect([result.moved, result.removed]).toEqual([0, 2]);
    expect(carryReads().map(askedOf)).toEqual([['one', 'two']]);
  });

  it("'publish': of two rows that land on one day the one that carries a note keeps it, and the one taken says what it carried", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([publishRow('early', '2026-10-13'), publishRow('noted', '2026-10-15')]);
    databaseAnswers({ noted: { note: true } });
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, publishOptions);
    expect(writtenIds()).toEqual(['noted']);
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['early'] } } });
    expect([result.moved, result.removed]).toEqual([1, 1]);
  });

  // What the edit says of the rows it takes (g641 L-6): Direkt's answer, made of the same read as the weights.
  const NOTHING_HANGING = { pupilMove: false, absenceCover: false, coverRequest: false, dayMoved: false };
  const noCarry = { substitute: false, roomChanged: false, note: false, lessonLog: false };
  const carriedAnswer = (calendarLessonId: string, date: string, over: Record<string, boolean>) => ({ calendarLessonId, date, ...noCarry, ...NOTHING_HANGING, ...over });

  it("'update' (Direkt): the rows that are taken say what they carried, as the publication's do: their own fields, the note to the substitute and what hangs on them, read before they go", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'plain', date: day('2026-10-13') },
      { id: 'vikarie', date: day('2026-10-20') },
      { id: 'pupil', date: day('2026-10-27') },
      { id: 'noted', date: day('2026-11-03') },
      { id: 'moves', date: day('2026-11-10') },
    ]);
    databaseAnswers(
      { vikarie: { substitute: true, roomChanged: true, note: true }, noted: { lessonLog: true } },
      ['2026-10-14', '2026-10-21', '2026-10-28', '2026-11-04'],
      [{ id: 'pupil', ...NOTHING_HANGING, pupilMove: true }],
    );
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, updateOptions);
    expect([result.moved, result.removed]).toEqual([1, 4]);
    expect(result.lostDayOperations).toEqual([
      carriedAnswer('vikarie', '2026-10-20', { substitute: true, roomChanged: true, note: true }),
      carriedAnswer('pupil', '2026-10-27', { pupilMove: true }),
      carriedAnswer('noted', '2026-11-03', { lessonLog: true }),
    ]);
    // Two statements for all the rows that are taken, and nothing else: the rows' own fields (the note to the substitute inside the statement) against the room the lesson is leaving,
    // then what hangs on them. Before the rows go.
    const taken = ['plain', 'vikarie', 'pupil', 'noted'];
    expect(carryReads().map((query) => query.values)).toEqual([[OLD_ROOM, taken, taken]]);
    expect(hangingReads().map(askedOf)).toEqual([taken]);
    const asked = (tx.$queryRaw.mock.calls as Array<[Raw]>).filter(([query]) => !isHold(query) && !isStandingRead(query) && !isKeptOffRead(query) && !isDayRead(query));
    expect(asked).toHaveLength(2);
    const readAt = tx.$queryRaw.mock.invocationCallOrder[(tx.$queryRaw.mock.calls as Array<[Raw]>).findIndex(([query]) => query === asked[0]![0])]!;
    expect(readAt).toBeLessThan(tx.calendarLesson.deleteMany.mock.invocationCallOrder[0]!);
  });

  it("'update' (Direkt): asks nothing of what the rows carry when no row is taken, and says nothing of a row that carried nothing", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([{ id: 'moves', date: day('2026-10-20') }]);
    databaseAnswers();
    const none = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, updateOptions);
    expect([none.removed, none.lostDayOperations]).toEqual([0, []]);
    expect([carryReads(), hangingReads()]).toEqual([[], []]);
    tx.$queryRaw.mockClear();
    tx.calendarLesson.findMany.mockResolvedValue([{ id: 'plain', date: day('2026-10-13') }]);
    databaseAnswers({}, ['2026-10-14']);
    const plain = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, updateOptions);
    expect([plain.removed, plain.lostDayOperations]).toEqual([1, []]);
  });

  it("'update' (Direkt): a row that NO TWIN weighed is not read again when it is taken: what it carried is what the weights were made of", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'noted', date: day('2026-10-13') },
      { id: 'vikarie', date: day('2026-10-13') },
    ]);
    databaseAnswers({ noted: { note: true }, vikarie: { substitute: true } });
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, updateOptions);
    // The row with a note is the one taken: the vikarie's row keeps the day.
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['noted'] } } });
    expect(result.lostDayOperations).toEqual([carriedAnswer('noted', '2026-10-13', { note: true })]);
    expect([carryReads().map(askedOf), hangingReads().map(askedOf)]).toEqual([[['noted', 'vikarie']], [['noted', 'vikarie']]]);
  });

  it("'update' (Direkt): of the rows that are taken only the ones that were not weighed are read", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'stays', date: day('2026-10-20') },
      { id: 'noted', date: day('2026-10-13') },
      { id: 'vikarie', date: day('2026-10-13') },
    ]);
    // 'stays' lands on a day a row of the lesson stays on, so it is taken; the other two land together, and the one with a note is taken.
    databaseAnswers({ noted: { note: true }, vikarie: { substitute: true } }, ['2026-10-21'], [{ id: 'stays', ...NOTHING_HANGING, pupilMove: true }]);
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, updateOptions);
    expect(result.removed).toBe(2);
    expect(result.lostDayOperations).toHaveLength(2);
    expect(result.lostDayOperations).toEqual(expect.arrayContaining([carriedAnswer('stays', '2026-10-20', { pupilMove: true }), carriedAnswer('noted', '2026-10-13', { note: true })]));
    expect(carryReads().map(askedOf)).toEqual([['noted', 'vikarie'], ['stays']]);
  });

  it("'publish': a twin that would have landed on the teacher's closure is taken, and not counted as cancelled", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([publishRow('twin', '2026-10-13'), publishRow('closed', '2026-10-20')]);
    standingOn('2026-10-14');
    const closure = (date: string) => ({ resourceType: 'TEACHER' as const, userId: NEW_TEACHER, roomId: null, studentGroupId: null, minGradeLevel: null, maxGradeLevel: null, date: day(date), startTime: time(0), endTime: time(23, 59) });
    const result = await propagateTemplateChange(tx as unknown as PrismaClient, before, after, {
      ...publishOptions,
      landing: landing({ closuresByDate: closuresByDateOf([closure('2026-10-14'), closure('2026-10-21')]) }),
    });
    // Both land on a closure: the one beside a row that stays is taken, the other is written CANCELLED, and only it is counted so.
    expect([result.moved, result.removed, result.cancelled]).toEqual([1, 1, 1]);
    expect(writtenIds()).toEqual(['closed']);
    expect(rowsWritten(tx).rows[0]).toMatchObject({ cause: 'TEACHER_UNAVAILABLE' });
  });
});

describe('NO TWIN, said beforehand (twinsOf, removedOnUpdate, standingDays)', () => {
  const arrival = (id: string, from: string, date: string) => ({ id, from, date });

  it('twinsOf: a row that lands on a day where a row stays is taken, and of two that land together the one that stood earlier keeps the day', () => {
    expect([...twinsOf([arrival('a', '2026-10-15', '2026-10-14'), arrival('b', '2026-10-22', '2026-10-21')], new Set(['2026-10-14']))]).toEqual(['a']);
    expect([...twinsOf([arrival('late', '2026-10-15', '2026-10-14'), arrival('early', '2026-10-13', '2026-10-14')], new Set())]).toEqual(['late']);
    // The same day of the week: the lower id keeps the day.
    expect([...twinsOf([arrival('b', '2026-10-15', '2026-10-14'), arrival('a', '2026-10-15', '2026-10-14')], new Set())]).toEqual(['b']);
    expect(twinsOf([], new Set(['2026-10-14'])).size).toBe(0);
  });

  it('twinsOf: of two that land together the one that carries most of its day keeps it, whichever stood earlier or has the lower id; a row beside one that stays is taken whatever it carries', () => {
    const weighed = (id: string, from: string, date: string, weight: number) => ({ id, from, date, weight });
    expect([...twinsOf([weighed('a', '2026-10-13', '2026-10-14', 0), weighed('b', '2026-10-15', '2026-10-14', 2)], new Set())]).toEqual(['a']);
    expect([...twinsOf([weighed('b', '2026-10-15', '2026-10-14', 2), weighed('a', '2026-10-13', '2026-10-14', 0)], new Set())]).toEqual(['a']);
    // Equal weights: the one that stood earlier, then the lower id, as before.
    expect([...twinsOf([weighed('b', '2026-10-15', '2026-10-14', 1), weighed('a', '2026-10-13', '2026-10-14', 1)], new Set())]).toEqual(['b']);
    // Three on one day: the heaviest keeps it, the two others go.
    expect([...twinsOf([weighed('a', '2026-10-13', '2026-10-14', 1), weighed('b', '2026-10-15', '2026-10-14', 3), weighed('c', '2026-10-16', '2026-10-14', 2)], new Set())].sort()).toEqual(['a', 'c']);
    // The day is a row's that stays: whatever the row that arrives carries, it is the one taken.
    expect([...twinsOf([weighed('a', '2026-10-15', '2026-10-14', 5)], new Set(['2026-10-14']))]).toEqual(['a']);
    // Another day is another day.
    expect([...twinsOf([weighed('a', '2026-10-13', '2026-10-14', 0), weighed('b', '2026-10-22', '2026-10-21', 4)], new Set())]).toEqual([]);
  });

  it('twinsOf: a row that would start at the very time a visiting row is held at is taken, though the day it lands on is free', () => {
    const at = '2026-10-14T08:00:00.000Z';
    expect([...twinsOf([{ ...arrival('a', '2026-10-13', '2026-10-14'), at }, arrival('b', '2026-10-20', '2026-10-21')], new Set(['2026-10-06', at]))]).toEqual(['a']);
    expect([...twinsOf([{ ...arrival('a', '2026-10-13', '2026-10-14'), at: '2026-10-14T13:00:00.000Z' }], new Set(['2026-10-06', at]))]).toEqual([]);
  });

  it('removedOnUpdate: a row moved in from another week takes the day it was moved from, and of the day it stands on only its time', () => {
    // Moved from Tuesday 6 October, a week that has passed, to Wednesday 21 October at 10:00: it stays there when the lesson becomes a Wednesday one.
    const visitor = {
      id: 'visitor',
      date: day('2026-10-21'),
      startsAt: new Date('2026-10-21T08:00:00.000Z'),
      movedFromDate: day('2026-10-06'),
      movedFromStartsAt: new Date('2026-10-06T06:00:00.000Z'),
      movedFromEndsAt: new Date('2026-10-06T07:00:00.000Z'),
    };
    const own = { id: 'own', date: day('2026-10-20'), ...NOT_MOVED };
    const taken = (hour: number) => removedOnUpdate([visitor, own], { dayOfWeek: 2 }, { ...after, dayOfWeek: 3, startTime: time(hour), endTime: time(hour + 1) }, 'Europe/Stockholm', NOW).map((row) => row.id);
    // The week's own lesson goes to the same day at another hour: two lessons that day, one of them a visitor.
    expect(taken(13)).toEqual([]);
    // At the very time the visitor is held at, it is taken: the lesson would otherwise stand twice at one time.
    expect(taken(10)).toEqual(['own']);
  });

  it('removedOnUpdate: the rows taken for another reason and the rows taken beside a row that stays, once each, with the rows as they were given', () => {
    const rows = [
      { id: 'past', date: day('2026-10-12'), ...NOT_MOVED },
      { id: 'twin', date: day('2026-10-15'), ...NOT_MOVED },
      { id: 'moves', date: day('2026-10-22'), ...NOT_MOVED },
    ];
    // Thursday to Wednesday at 15:00: Thursday 15 October lands on Wednesday 14 October at 15:00 (still ahead of NOW), where a row stays.
    const to = { ...after, dayOfWeek: 3, startTime: time(15), endTime: time(16) };
    const removed = removedOnUpdate(rows, { dayOfWeek: 4 }, to, 'Europe/Stockholm', NOW, new Set(['2026-10-14']));
    expect(removed.map((row) => row.id)).toEqual(['past', 'twin']);
    expect(removedOnUpdate(rows, { dayOfWeek: 4 }, to, 'Europe/Stockholm', NOW).map((row) => row.id)).toEqual(['past']);
    expect(wouldRemoveOnUpdate(rows, { dayOfWeek: 4 }, to, 'Europe/Stockholm', NOW, new Set(['2026-10-14']))).toBe(2);
  });

  it('removedOnUpdate: of two rows that land on one day the heavier keeps it when the rows say what they weigh, and the one that stood earlier when they say nothing (g645 F5)', () => {
    const to = { ...after, dayOfWeek: 3, startTime: time(15), endTime: time(16) };
    const two = (plain: number, vikarie: number) => [
      { id: 'plain', date: day('2026-10-13'), weight: plain, ...NOT_MOVED },
      { id: 'vikarie', date: day('2026-10-13'), weight: vikarie, ...NOT_MOVED },
    ];
    expect(removedOnUpdate(two(0, 128), { dayOfWeek: 2 }, to, 'Europe/Stockholm', NOW).map((row) => row.id)).toEqual(['plain']);
    expect(removedOnUpdate(two(128, 0), { dayOfWeek: 2 }, to, 'Europe/Stockholm', NOW).map((row) => row.id)).toEqual(['vikarie']);
    // No weights: as before, the lower id of two equals keeps the day.
    expect(removedOnUpdate([{ id: 'plain', date: day('2026-10-13'), ...NOT_MOVED }, { id: 'vikarie', date: day('2026-10-13'), ...NOT_MOVED }], { dayOfWeek: 2 }, to, 'Europe/Stockholm', NOW).map((row) => row.id)).toEqual(['vikarie']);
  });

  describe('removedOnUpdateAsCarried: what the edit would take, as the edit takes it (g645 F5, g656 #2/#3)', () => {
    const to = { ...after, dayOfWeek: 3, startTime: time(15), endTime: time(16) };
    let db: TxMock;
    beforeEach(() => {
      db = createTxMock();
      db.$queryRaw.mockImplementation(async (query: Raw) => {
        if (isCarryRead(query)) {
          const asked = (query.values ?? []).filter(Array.isArray).at(-1) as string[];
          return asked.map((id) => ({ id, substitute: id === 'vikarie', roomChanged: false, note: false, lessonLog: false }));
        }
        return [];
      });
    });
    const carryReadsOf = () => (db.$queryRaw.mock.calls as Array<[Raw]>).map(([query]) => query).filter(isCarryRead);

    it('weighs the rows that compete for a day: the row with a vikarie is kept, though the other has the lower id, and the weights are asked of those two rows only, in one statement', async () => {
      const rows = [
        { id: 'plain', date: day('2026-10-13'), ...NOT_MOVED },
        { id: 'vikarie', date: day('2026-10-13'), ...NOT_MOVED },
        { id: 'alone', date: day('2026-10-20'), ...NOT_MOVED },
      ];
      const removed = await removedOnUpdateAsCarried(db as unknown as PrismaClient, rows, { dayOfWeek: 2 }, to, 'Europe/Stockholm', NOW, { lessonRoomId: null });
      expect(removed.map((row) => row.id)).toEqual(['plain']);
      expect(carryReadsOf().map((query) => (query.values ?? []).filter(Array.isArray).at(-1))).toEqual([['plain', 'vikarie']]);
    });

    it('asks nothing of the database when no two rows land together, or the day is a row that stays\'s', async () => {
      const rows = [{ id: 'a', date: day('2026-10-13'), ...NOT_MOVED }, { id: 'b', date: day('2026-10-20'), ...NOT_MOVED }];
      expect(await removedOnUpdateAsCarried(db as unknown as PrismaClient, rows, { dayOfWeek: 2 }, to, 'Europe/Stockholm', NOW, { lessonRoomId: null })).toEqual([]);
      const together = [{ id: 'one', date: day('2026-10-13'), ...NOT_MOVED }, { id: 'two', date: day('2026-10-13'), ...NOT_MOVED }];
      const removed = await removedOnUpdateAsCarried(db as unknown as PrismaClient, together, { dayOfWeek: 2 }, to, 'Europe/Stockholm', NOW, { standing: new Set(['2026-10-14']), lessonRoomId: null });
      expect(removed.map((row) => row.id)).toEqual(['one', 'two']);
      expect(db.$queryRaw).not.toHaveBeenCalled();
    });

    it('asks nothing of rows that do not change day: two rows of one day that only the clock moves stay on it, and no row is weighed (g701)', async () => {
      const clockOnly = { ...after, dayOfWeek: 2, startTime: time(15), endTime: time(16) };
      const twins = [{ id: 'one', date: day('2026-10-13'), ...NOT_MOVED }, { id: 'two', date: day('2026-10-13'), ...NOT_MOVED }];
      const removed = await removedOnUpdateAsCarried(db as unknown as PrismaClient, twins, { dayOfWeek: 2 }, clockOnly, 'Europe/Stockholm', NOW, { lessonRoomId: null });
      expect(removed).toEqual([]);
      expect(db.$queryRaw).not.toHaveBeenCalled();
    });

    describe('an edit that moves nothing (onlyDrift)', () => {
      // Wednesday to Wednesday at 15:00 for a lesson whose template window ended on 14 October: the rows after it no longer stand.
      const same = { ...to, endDate: day('2026-10-14') };
      const movedRow = { id: 'moved', date: day('2026-10-28'), movedFromDate: day('2026-10-27'), movedFromStartsAt: new Date('2026-10-27T09:00:00.000Z'), movedFromEndsAt: new Date('2026-10-27T10:00:00.000Z'), movedFromRoomId: null };
      const rows = [{ id: 'gone', date: day('2026-10-21'), ...NOT_MOVED }, movedRow, { id: 'kept', date: day('2026-10-14'), ...NOT_MOVED }];

      it('takes the rows that no longer stand and leaves a row moved for its date, which its own mark says', async () => {
        const removed = await removedOnUpdateAsCarried(db as unknown as PrismaClient, rows, { dayOfWeek: 3 }, same, 'Europe/Stockholm', NOW, { lessonRoomId: null, onlyDrift: true });
        expect(removed.map((row) => row.id)).toEqual(['gone']);
        expect(db.calendarLesson.findMany).not.toHaveBeenCalled();
      });

      it('asks nothing when no row would be taken, and weighs no rows: nothing lands anywhere', async () => {
        const removed = await removedOnUpdateAsCarried(db as unknown as PrismaClient, [{ id: 'kept', date: day('2026-10-14'), ...NOT_MOVED }], { dayOfWeek: 3 }, same, 'Europe/Stockholm', NOW, { lessonRoomId: null, onlyDrift: true });
        expect(removed).toEqual([]);
        expect(db.calendarLesson.findMany).not.toHaveBeenCalled();
        expect(db.$queryRaw).not.toHaveBeenCalled();
      });
    });
  });

  it('standingDays: one statement for all the lessons, by the negation of the rule that selects what a change may rewrite, and none when there is no lesson to ask for', async () => {
    const tx = createTxMock();
    tx.calendarLesson.findMany.mockResolvedValue([
      { masterLessonId: 'a', date: day('2026-10-21') },
      { masterLessonId: 'a', date: day('2026-11-04') },
      { masterLessonId: 'b', date: day('2026-10-22') },
      { masterLessonId: null, date: day('2026-10-23') },
    ]);
    const days = await standingDays(tx as unknown as PrismaClient, ['a', 'b', 'c'], NOW);
    expect(tx.calendarLesson.findMany).toHaveBeenCalledTimes(1);
    expect(tx.calendarLesson.findMany.mock.calls[0]![0].where).toMatchObject({
      masterLessonId: { in: ['a', 'b', 'c'] },
      NOT: { status: 'SCHEDULED', startsAt: { gt: NOW }, attendanceRecords: { none: {} } },
    });
    expect([...days.get('a')!]).toEqual(['2026-10-21', '2026-11-04']);
    expect([...days.get('b')!]).toEqual(['2026-10-22']);
    // By the rows' own days, and a lesson moved to a day that has passed is still found.
    expect(tx.calendarLesson.findMany.mock.calls[0]![0].where.OR).toEqual([{ date: { gte: expect.any(Date) } }, { movedFromDate: { gte: expect.any(Date) } }]);
    const moved = createTxMock();
    const at = new Date('2026-11-04T13:00:00.000Z');
    moved.calendarLesson.findMany.mockResolvedValue([{ masterLessonId: 'a', date: day('2026-11-04'), movedFromDate: day('2026-10-21'), startsAt: at, status: 'SCHEDULED' }]);
    expect([...(await standingDays(moved as unknown as PrismaClient, ['a'], NOW)).get('a')!]).toEqual(['2026-10-21', at.toISOString()]);
    expect(days.get('c')!.size).toBe(0);
    const none = createTxMock();
    expect((await standingDays(none as unknown as PrismaClient, [], NOW)).size).toBe(0);
    expect(none.calendarLesson.findMany).not.toHaveBeenCalled();
  });
});

/*
 * g631 F2: carryDraft holds and reads the rows of every lesson it carries before the first write (hold-lesson-rows.ts), and hands each lesson's here. Rows in 2096: the
 * function asks which have begun by the clock of the moment, as the read it replaces does.
 */
describe("propagateTemplateChange, 'publish' with the rows read ahead", () => {
  const row = (id: string, date: string, over: Partial<AheadRow> = {}): AheadRow => ({
    id,
    date: day(date),
    startsAt: new Date(`${date}T07:00:00.000Z`),
    endsAt: new Date(`${date}T08:00:00.000Z`),
    roomId: OLD_ROOM,
    note: null,
    ...NOT_MOVED,
    teachers: [{ teacherId: OLD_TEACHER, role: 'LEAD' }],
    _count: { lessonLogs: 0 },
    reconcilable: true,
    ...over,
  });
  const run = (tx: TxMock, ahead: AheadRow[]) =>
    propagateTemplateChange(tx as unknown as PrismaClient, before, after, {
      timezone: 'Europe/Stockholm',
      schoolId: 'school',
      mode: 'publish',
      range: { from: '2096-10-08', to: '2096-10-31' },
      landing: landing(),
      now: new Date('2096-10-08T00:00:00.000Z'),
      ahead,
    });
  let tx: TxMock;
  beforeEach(() => {
    tx = createTxMock();
  });

  it('reads no row and holds none, and asks the days that are taken of the rows it was given', async () => {
    // 2096-10-09 is a Tuesday. The lesson moves to Wednesday, and a cancelled row of it stands on the Wednesday of the first week: that week's moving row is taken (NO TWIN).
    const result = await run(tx, [row('r1', '2096-10-09'), row('r2', '2096-10-16'), row('stays', '2096-10-10', { reconcilable: false })]);
    expect(tx['calendarLesson']!['findMany']).not.toHaveBeenCalled();
    const sent = (tx.$queryRaw.mock.calls as Array<[Raw]>).map(([query]) => (query.strings ?? []).join('?'));
    expect(sent.filter((text) => /FOR NO KEY UPDATE|SELECT DISTINCT to_char/.test(text))).toEqual([]);
    expect(result).toMatchObject({ moved: 1, removed: 1, movedIds: ['r2'] });
    expect(tx['calendarLesson']!['deleteMany']).toHaveBeenCalledWith({ where: { id: { in: ['r1'] } } });
  });

  it('writes on a moved row that stays only the rooms the rule changes: the room of the day is left to the row, so that one changed meanwhile stands', async () => {
    // Moved from Tuesday 10:00 (the lesson's place in `after` on a Tuesday) to Thursday, given a room for the day; only the room it left follows the lesson's.
    const moved = row('moved', '2096-10-11', {
      roomId: 'room-day',
      movedFromDate: day('2096-10-09'),
      movedFromStartsAt: new Date('2096-10-09T08:00:00.000Z'),
      movedFromEndsAt: new Date('2096-10-09T09:00:00.000Z'),
      movedFromRoomId: OLD_ROOM,
    });
    await propagateTemplateChange(tx as unknown as PrismaClient, before, { ...after, dayOfWeek: 2 }, {
      timezone: 'Europe/Stockholm',
      schoolId: 'school',
      mode: 'publish',
      range: { from: '2096-10-08', to: '2096-10-31' },
      landing: landing(),
      now: new Date('2096-10-08T00:00:00.000Z'),
      ahead: [moved],
    });

    const [query] = (tx.$executeRaw.mock.calls as unknown as Array<[{ strings: string[]; values: unknown[] }]>).find(([sql]) => sql.strings.join('?').includes('v."newRoom"'))!;
    expect(query.strings.join('?')).toContain('CASE WHEN v."newRoom" THEN NULLIF(v."roomId", \'\')::uuid ELSE c."roomId" END');
    // keeps, newRoom and newOriginRoom, before the ids of the WHERE.
    expect(query.values.slice(-4, -1)).toEqual([[false], [false], [true]]);
  });

  it('carries no row that has begun since it was read, and none that cannot be carried', async () => {
    const result = await run(tx, [row('begun', '2096-10-09', { startsAt: new Date('2020-01-07T07:00:00.000Z') }), row('cancelled', '2096-10-16', { reconcilable: false })]);
    expect(result).toMatchObject({ moved: 0, removed: 0 });
    expect(rowsWritten(tx).rows).toEqual([]);
  });

  it('puts the lead teachers of its rows on the caller\'s list instead of writing them, and the list is written in two statements', async () => {
    const leads: TeacherWrites = { rewrite: ['other'], create: [{ id: 'other', teacherId: 'third' }] };
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, {
      timezone: 'Europe/Stockholm',
      schoolId: 'school',
      mode: 'publish',
      range: { from: '2096-10-08', to: '2096-10-31' },
      landing: landing(),
      now: new Date('2096-10-08T00:00:00.000Z'),
      ahead: [row('r1', '2096-10-09'), row('r2', '2096-10-16')],
      teacherWrites: leads,
    });
    const texts = () => (tx.$executeRaw.mock.calls as Array<[Raw]>).map(([query]) => (query.strings ?? []).join('?'));
    expect(texts().filter((text) => /CalendarLessonTeachers/.test(text))).toEqual([]);
    expect(leads).toEqual({ rewrite: ['other', 'r1', 'r2'], create: [{ id: 'other', teacherId: 'third' }, { id: 'r1', teacherId: NEW_TEACHER }, { id: 'r2', teacherId: NEW_TEACHER }] });
    await writeCollectedTeachers(tx as unknown as PrismaClient, 'school', leads);
    const written = (tx.$executeRaw.mock.calls as Array<[Raw]>).filter(([query]) => /CalendarLessonTeachers/.test((query.strings ?? []).join('?')));
    expect(written).toHaveLength(2);
    expect(written[0]![0].values).toEqual([['other', 'r1', 'r2']]);
    expect(written[1]![0].values).toEqual(['school', ['other', 'r1', 'r2'], ['third', NEW_TEACHER, NEW_TEACHER]]);
  });

  it('counts, and names, the rows that only change teachers: the families are told of them, and not of a row that stays as it is', async () => {
    const writes: TeacherWrites = { rewrite: [], create: [] };
    const result = await propagateTemplateChange(
      tx as unknown as PrismaClient,
      { ...before, coTeacherId: 'co-old' },
      { ...after, dayOfWeek: before.dayOfWeek, roomId: before.roomId, teacherId: before.teacherId, coTeacherId: 'co-new' },
      {
        timezone: 'Europe/Stockholm',
        schoolId: 'school',
        mode: 'publish',
        range: { from: '2096-10-08', to: '2096-10-31' },
        landing: landing(),
        now: new Date('2096-10-08T00:00:00.000Z'),
        teachersOnly: true,
        teacherWrites: writes,
        ahead: [
          row('has-the-old-one', '2096-10-09', { teachers: [{ teacherId: OLD_TEACHER, role: 'LEAD' }, { teacherId: 'co-old', role: 'ASSISTANT' }] }),
          row('lost-its-co-teacher-for-the-day', '2096-10-16'),
          row('has-another-for-its-day', '2096-10-23', { teachers: [{ teacherId: OLD_TEACHER, role: 'LEAD' }, { teacherId: 'co-of-the-day', role: 'ASSISTANT' }] }),
        ],
      },
    );
    expect(result).toMatchObject({ moved: 2, movedIds: ['has-the-old-one', 'lost-its-co-teacher-for-the-day'] });
    expect(writes).toMatchObject({
      unassist: [{ id: 'has-the-old-one', teacherId: 'co-old' }],
      assist: [{ id: 'has-the-old-one', teacherId: 'co-new' }, { id: 'lost-its-co-teacher-for-the-day', teacherId: 'co-new' }],
    });
  });

  it('asks the lesson logs again of a row it takes: one may have been written since the rows were read', async () => {
    tx['calendarLesson']!['findMany']!.mockResolvedValue([]);
    tx['lessonLog']!['findMany']!.mockResolvedValue([{ calendarLessonId: 'r1' }]);
    // A cancelled row of the lesson stands on the Wednesday, so the Tuesday row is taken (NO TWIN).
    const result = await run(tx, [row('r1', '2096-10-09'), row('stays', '2096-10-10', { reconcilable: false })]);
    expect(tx['lessonLog']!['findMany']).toHaveBeenCalledWith({ where: { calendarLessonId: { in: ['r1'] } }, select: { calendarLessonId: true } });
    expect(result.lostDayOperations).toEqual([expect.objectContaining({ calendarLessonId: 'r1', lessonLog: true })]);
  });
});

describe("propagateTemplateChange, 'publish': a pass moved from a day that has passed, when the change itself puts nobody on it (F9)", () => {
  // The pass was left with the teacher its own day had. The lesson's teacher has changed since, and only the room changes now.
  const standing = { id: 'master', dayOfWeek: 2, teacherId: 'teacher-since', roomId: OLD_ROOM };
  const pass: AheadRow = {
    id: 'waiting',
    date: day('2096-10-11'),
    startsAt: new Date('2096-10-11T07:00:00.000Z'),
    endsAt: new Date('2096-10-11T08:00:00.000Z'),
    roomId: OLD_ROOM,
    note: null,
    movedFromDate: day('2020-01-07'),
    movedFromStartsAt: new Date('2020-01-07T09:00:00.000Z'),
    movedFromEndsAt: new Date('2020-01-07T10:00:00.000Z'),
    movedFromRoomId: OLD_ROOM,
    teachers: [{ teacherId: OLD_TEACHER, role: 'LEAD' }],
    _count: { lessonLogs: 0 },
    reconcilable: true,
  };
  const writtenOn = async (keptOff: boolean) => {
    const tx = createTxMock();
    tx.$queryRaw.mockImplementation(async (query: Raw) =>
      isKeptOffRead(query) && keptOff ? [{ lessonId: 'waiting', teacherId: 'teacher-since', decision: 'CANCELLED', staffed: true }] : (holdAnswer(query) ?? []),
    );
    await propagateTemplateChange(tx as unknown as PrismaClient, standing, { ...after, dayOfWeek: 2, teacherId: 'teacher-since' }, {
      timezone: 'Europe/Stockholm',
      schoolId: 'school',
      mode: 'publish',
      range: { from: '2096-10-08', to: '2096-10-31' },
      landing: landing(),
      now: new Date('2096-10-08T00:00:00.000Z'),
      ahead: [pass],
      originOf: async () => new Map([['waiting', { teacherId: OLD_TEACHER, coTeacherId: null, roomId: OLD_ROOM }]]),
    });
    return statementsLike(tx, /INSERT INTO "CalendarLessonTeachers"/).flatMap((query) => query.values.flat());
  };

  it("gives it the lesson's teacher of today", async () => {
    expect(await writtenOn(false)).toContain('teacher-since');
  });

  it("does not put back a teacher a day's decision keeps off it", async () => {
    expect(await writtenOn(true)).not.toContain('teacher-since');
  });
});
