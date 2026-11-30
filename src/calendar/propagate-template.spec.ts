import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { rowsWritten, stampWritten, statementsLike, textOf } from '../../test/utils/set-writes';
import type { PrismaClient } from '@prisma/client';
import { propagateTemplateChange } from './propagate-template';
import { breakDaysOf, closuresByDateOf, type PublishDaysContext } from './publish-days';
import { PUBLISH_NOTE_TEACHER_UNAVAILABLE } from './calendar.service';

const NOW = new Date('2026-10-12T06:00:00.000Z'); // Monday 08:00 in Stockholm
/** A row with no lesson log (Lektionslogg); a note to the substitute is app.substitute_noted_lessons's answer. */
const NO_LOG = { lessonLogs: 0 };
/** What hangs on a row besides its own fields (lost-day-operations.ts): none of it, for a row of these tests. */
const NO_HANGING = { pupilMove: false, absenceCover: false, coverRequest: false, dayMoved: false };
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const time = (h: number, m = 0) => new Date(Date.UTC(1970, 0, 1, h, m));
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
      select: { id: true, date: true },
    });
    expect(tx.calendarLesson.findMany.mock.calls[0]![0].where).not.toHaveProperty('date');
    // The row is written with the others in one statement, and the room is the template's.
    const written = rowsWritten(tx);
    expect(written.roomId).toBe(NEW_ROOM);
    expect(written.rows).toEqual([{ id: 'r1', date: '2026-10-14', startsAt: expect.any(String), endsAt: expect.any(String) }]);
    // The LEAD: the old one goes and the new one is written, each in one statement, the new one only where there is no vikarie.
    const lead = statementsLike(tx, /CalendarLessonTeachers/);
    expect(lead.map(textOf).map((text) => text.trim().split(' ')[0])).toEqual(['DELETE', 'INSERT']);
    expect(lead[0]!.values).toEqual([['r1']]);
    expect(textOf(lead[1]!)).toContain("x.\"role\" = 'SUBSTITUTE'");
    expect(result).toEqual({ moved: 1, removed: 0, cancelled: 0, movedIds: [], lostDayOperations: [] });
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

    it('writes and counts only the row whose clock is not the lesson\'s, and sends nothing about who moved a row when all of them agree', async () => {
      const result = await drift([
        { id: 'agrees', date: day('2026-10-13'), ...agrees },
        { id: 'late', date: day('2026-10-20'), ...late },
      ]);

      expect(result).toEqual({ moved: 1, removed: 0, cancelled: 0, movedIds: [], lostDayOperations: [] });
      expect(rowsWritten(tx).rows).toEqual([{ id: 'late', date: '2026-10-20', startsAt: '2026-10-20T08:00:00.000Z', endsAt: '2026-10-20T09:00:00.000Z' }]);
      tx.$executeRaw.mockClear();
      tx.classTeacherChange.findMany.mockClear();
      await drift([{ id: 'agrees', date: day('2026-10-13'), ...agrees }]);
      expect(statementsLike(tx, /UPDATE "CalendarLessons" c/)).toEqual([]);
      expect(tx.classTeacherChange.findMany).not.toHaveBeenCalled();
    });

    it('leaves a row a klasslärare has moved for its day (a published OCCASION_MOVE) alone, and still carries back a row that came apart by itself', async () => {
      tx.classTeacherChange.findMany.mockResolvedValue([{ calendarLessonId: 'moved-by-hand' }]);

      const result = await drift([
        { id: 'moved-by-hand', date: day('2026-10-13'), startsAt: new Date('2026-10-13T11:00:00.000Z'), endsAt: new Date('2026-10-13T12:00:00.000Z') },
        { id: 'late', date: day('2026-10-20'), ...late },
      ]);

      expect(result.moved).toBe(1);
      expect(rowsWritten(tx).rows.map((row) => row.id)).toEqual(['late']);
      expect(tx.classTeacherChange.findMany).toHaveBeenCalledTimes(1);
      expect(tx.classTeacherChange.findMany.mock.calls[0]![0]).toEqual({
        where: { calendarLessonId: { in: ['moved-by-hand', 'late'] }, kind: 'OCCASION_MOVE', status: 'PUBLISHED' },
        select: { calendarLessonId: true },
      });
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
    expect(tx.calendarLesson.findMany.mock.calls[0]![0].where.date).toEqual({ gte: day('2026-10-13'), lte: day('2026-10-31') });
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
    tx.$queryRaw.mockResolvedValue([{ id: 'note' }]);
    const result = await run(
      'publish',
      landing({ breakDays: breakDaysOf([{ startDate: day('2026-10-26'), endDate: day('2026-10-30'), minGradeLevel: null, maxGradeLevel: null }], '2026-10-01', '2026-12-31') }),
    );
    expect(tx.calendarLesson.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['homework', 'note', 'nothing'] } } });
    expect(result.lostDayOperations).toEqual([
      { calendarLessonId: 'homework', date: '2026-10-27', substitute: false, roomChanged: false, note: false, lessonLog: true, ...NO_HANGING },
      { calendarLessonId: 'note', date: '2026-10-28', substitute: false, roomChanged: false, note: false, lessonLog: true, ...NO_HANGING },
    ]);
    // Asked once for the notes and once for what else hangs on the rows, for the rows about to go, before they go.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    const [asked] = tx.$queryRaw.mock.calls[0] as [{ strings: string[]; values: unknown[] }];
    expect([asked.strings.join('?'), asked.values]).toEqual([
      'SELECT id FROM app.substitute_noted_lessons(?::uuid[]) AS id',
      [['homework', 'note', 'nothing']],
    ]);
    expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(tx.calendarLesson.deleteMany.mock.invocationCallOrder[0]!);
  });

  it("'publish' names a removed row that only carried a pupil moved there, a decision about a teacher's absence or a question to the colleagues that still waits", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      { id: 'moved', date: day('2026-10-27'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'absence', date: day('2026-10-28'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'asked', date: day('2026-10-29'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'nothing', date: day('2026-10-30'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
      { id: 'dayMoved', date: day('2026-10-29'), roomId: OLD_ROOM, note: null, teachers: [], _count: NO_LOG },
    ]);
    tx.$queryRaw.mockImplementation(async (query: { strings: string[] }) =>
      /dayOperations|LessonPupilMoves/.test(query.strings.join('?'))
        ? [
            { id: 'moved', pupilMove: true, absenceCover: false, coverRequest: false },
            { id: 'absence', pupilMove: false, absenceCover: true, coverRequest: false },
            { id: 'asked', pupilMove: false, absenceCover: false, coverRequest: true },
            { id: 'nothing', pupilMove: false, absenceCover: false, coverRequest: false },
            { id: 'dayMoved', pupilMove: false, absenceCover: false, coverRequest: false, dayMoved: true },
          ]
        : [],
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
    expect(tx.$queryRaw).not.toHaveBeenCalled();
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

  it("'publish' writes no statement for the LEAD when no row has the old lead, or when the teacher is the same, however the rows move", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([publishRow('r1', '2026-10-13', [{ teacherId: 'somebody-else', role: 'LEAD' }]), publishRow('r2', '2026-10-20', [])]);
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

  it("'publish' does not give a row its new lead when the new teacher already stands on it in another role, but still takes its old lead away", async () => {
    tx.calendarLesson.findMany.mockResolvedValue([
      publishRow('assistant', '2026-10-13', [{ teacherId: OLD_TEACHER, role: 'LEAD' }, { teacherId: NEW_TEACHER, role: 'ASSISTANT' }]),
      publishRow('plain', '2026-10-20', [{ teacherId: OLD_TEACHER, role: 'LEAD' }]),
    ]);
    await propagateTemplateChange(tx as unknown as PrismaClient, before, after, options('publish'));
    const [removed, written] = statementsLike(tx, /CalendarLessonTeachers/);
    expect(removed!.values).toEqual([['assistant', 'plain']]);
    // The INSERT is given the rows to write on, and a unique key (lesson, teacher) would refuse the whole change on the one that has the teacher.
    expect(written!.values).toEqual(expect.arrayContaining([['plain']]));
    expect(written!.values).not.toEqual(expect.arrayContaining([['assistant', 'plain']]));
  });

  it("writes a set of more rows than WRITE_CHUNK in statements of at most 5 000 rows, and every row once (a lesson never has so many: the bound is not a batch size)", async () => {
    const rows = Array.from({ length: 5001 }, (_, index) => ({ id: `row-${index}`, date: day('2026-10-13') }));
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
