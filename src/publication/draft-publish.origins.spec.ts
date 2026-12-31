import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import * as holds from '../calendar/hold-lesson-rows';
import * as propagate from '../calendar/propagate-template';
import { carryDraft, type DraftWindow } from './draft-publish';
import * as published from './published-grundschema';
import * as templates from './published-templates';
import * as bands from './split-band';

/*
 * WHAT A PASS MOVED FROM A PASSED DAY MAY FOLLOW FROM is the part of that day (originTemplates), and every lesson of the publication that has such a pass asks for it. Asked once
 * a lesson it was some seven statements each (g850b L2: 485 against 204 with a hundred such passes), so the passes read ahead are asked for together.
 */

const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
const master = (id: string, roomId: string | null) => ({
  id,
  academicYearId: 'year',
  subjectId: 'subject',
  studentGroupId: 'class',
  teacherId: 'teacher',
  coTeacherId: null,
  roomId,
  dayOfWeek: 2,
  startTime: time('08:00'),
  endTime: time('09:00'),
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isParked: false,
  isLocked: false,
  isGenerated: false,
  splitOfId: null,
  extraGroups: [],
  participants: [],
  subject: { id: 'subject', name: 'Matematik' },
  studentGroup: { id: 'class', name: '7A' },
});
const snapshotOf = (id: string) => ({ ...master(id, 'room-1'), masterLessonId: id, extraGroupIds: [], studentIds: [] });
const aheadRow = (id: string, movedFromDate: Date | null) => ({ id, movedFromDate }) as unknown as holds.AheadRow;

describe('carryDraft: the parts of the days passed passes were moved from', () => {
  afterEach(() => jest.restoreAllMocks());

  it('are asked for once for every lesson of the publication, each pass as a pass of its own lesson, and each lesson is answered from that', async () => {
    const tx = createTxMock();
    tx['availabilityConstraint']!['findMany']!.mockResolvedValue([]);
    tx['schoolBreak']!['findMany']!.mockResolvedValue([]);
    tx['studentGroup']!['findMany']!.mockResolvedValue([]);
    tx['publishedLesson']!['findMany']!.mockResolvedValue([snapshotOf('a'), snapshotOf('b')]);
    tx['publicationPendingRemoval']!['deleteMany']!.mockResolvedValue({ count: 0 });
    jest.spyOn(published, 'snapshotRanges').mockResolvedValue([{ id: 'publication', publishedAt: new Date('2026-08-01T00:00:00.000Z'), validFrom: '2026-08-01', validTo: '2027-06-30' }]);
    jest.spyOn(holds, 'holdRowsForCarry').mockResolvedValue(undefined as never);
    jest.spyOn(holds, 'readRowsAhead').mockResolvedValue(
      new Map([
        ['a', [aheadRow('row-a', day('2026-09-01')), aheadRow('row-a-still', null)]],
        ['b', [aheadRow('row-b', day('2026-09-08'))]],
      ]),
    );
    const part = { dayOfWeek: 2, startTime: time('08:00'), endTime: time('09:00'), recurrence: 'ALL_WEEKS', roomId: 'room-1', teacherId: 'teacher', coTeacherId: null } as never;
    const asked = jest.spyOn(templates, 'originTemplates').mockResolvedValue(new Map([['row-a', part], ['row-b', part]]));
    const answers: Array<[string, string[]]> = [];
    jest.spyOn(propagate, 'propagateTemplateChange').mockImplementation(async (_tx, before, _after, options) => {
      const rows = options.ahead!.flatMap((row) => (row.movedFromDate ? [{ id: row.id, movedFromDate: row.movedFromDate }] : []));
      const found = await options.originOf!(rows);
      answers.push([before.id, rows.filter((row) => found.has(row.id)).map((row) => row.id)]);
      return { moved: 0, removed: 0, cancelled: 0, movedIds: [], lostDayOperations: [], leftOpen: 0 };
    });

    const window: DraftWindow = {
      schoolId: 'school',
      academicYearId: 'year',
      timezone: 'Europe/Stockholm',
      validFrom: '2026-10-01',
      validTo: '2027-06-11',
      masters: [master('a', 'room-2'), master('b', 'room-2')] as never,
      now: new Date('2026-10-01T06:00:00.000Z'),
    };
    await carryDraft(tx as unknown as PrismaClient, window);

    expect(asked).toHaveBeenCalledTimes(1);
    expect(asked.mock.calls[0]![3]).toEqual([
      { id: 'row-a', movedFromDate: day('2026-09-01'), masterLessonId: 'a' },
      { id: 'row-b', movedFromDate: day('2026-09-08'), masterLessonId: 'b' },
    ]);
    expect(answers).toEqual([
      ['a', ['row-a']],
      ['b', ['row-b']],
    ]);
  });

  it('are asked for the lesson that takes a half back, of the rows it is given', async () => {
    const tx = createTxMock();
    tx['availabilityConstraint']!['findMany']!.mockResolvedValue([]);
    tx['schoolBreak']!['findMany']!.mockResolvedValue([]);
    tx['studentGroup']!['findMany']!.mockResolvedValue([]);
    // The half was published on Thursdays with a teacher of its own; the draft has put it back into the lesson it was cut from.
    tx['publishedLesson']!['findMany']!.mockResolvedValue([snapshotOf('whole'), { ...snapshotOf('half'), splitOfId: 'whole', dayOfWeek: 4, teacherId: 'other' }]);
    tx['publicationPendingRemoval']!['deleteMany']!.mockResolvedValue({ count: 0 });
    jest.spyOn(published, 'snapshotRanges').mockResolvedValue([{ id: 'publication', publishedAt: new Date('2026-08-01T00:00:00.000Z'), validFrom: '2026-08-01', validTo: '2027-06-30' }]);
    jest.spyOn(holds, 'holdRowsForCarry').mockResolvedValue(undefined as never);
    jest.spyOn(holds, 'readRowsAhead').mockResolvedValue(new Map());
    jest.spyOn(bands, 'takeBackHalfRows').mockResolvedValue(new Map([['half', 1]]));
    const asked = jest.spyOn(templates, 'originTemplates').mockResolvedValue(new Map());
    jest.spyOn(propagate, 'propagateTemplateChange').mockImplementation(async (_tx, _before, _after, options) => {
      await options.originOf!([{ id: 'given', movedFromDate: day('2026-09-03') }]);
      return { moved: 0, removed: 0, cancelled: 0, movedIds: [], lostDayOperations: [], leftOpen: 0 };
    });

    await carryDraft(tx as unknown as PrismaClient, {
      schoolId: 'school',
      academicYearId: 'year',
      timezone: 'Europe/Stockholm',
      validFrom: '2026-10-01',
      validTo: '2027-06-11',
      masters: [master('whole', 'room-1')] as never,
      now: new Date('2026-10-01T06:00:00.000Z'),
    });

    expect(asked.mock.calls.map((call) => call[3]).filter((rows) => rows.length > 0)).toEqual([[{ id: 'given', movedFromDate: day('2026-09-03'), masterLessonId: 'whole' }]]);
  });

  it('are asked anew for a lesson that reads its own rows though others were read ahead: a donor that took a half back and has a change of its own', async () => {
    const tx = createTxMock();
    tx['availabilityConstraint']!['findMany']!.mockResolvedValue([]);
    tx['schoolBreak']!['findMany']!.mockResolvedValue([]);
    tx['studentGroup']!['findMany']!.mockResolvedValue([]);
    tx['publishedLesson']!['findMany']!.mockResolvedValue([snapshotOf('whole'), { ...snapshotOf('half'), splitOfId: 'whole', dayOfWeek: 4, teacherId: 'other' }, snapshotOf('b')]);
    tx['publicationPendingRemoval']!['deleteMany']!.mockResolvedValue({ count: 0 });
    jest.spyOn(published, 'snapshotRanges').mockResolvedValue([{ id: 'publication', publishedAt: new Date('2026-08-01T00:00:00.000Z'), validFrom: '2026-08-01', validTo: '2027-06-30' }]);
    jest.spyOn(holds, 'holdRowsForCarry').mockResolvedValue(undefined as never);
    // The donor's rows are not among those read ahead (its half's were just written to it), so what was asked together says nothing of them.
    jest.spyOn(holds, 'readRowsAhead').mockResolvedValue(new Map([['b', [aheadRow('row-b', day('2026-09-08'))]]]));
    jest.spyOn(bands, 'takeBackHalfRows').mockResolvedValue(new Map([['half', 1]]));
    const part = { dayOfWeek: 2, startTime: time('08:00'), endTime: time('09:00'), recurrence: 'ALL_WEEKS', roomId: 'room-1', teacherId: 'teacher', coTeacherId: null } as never;
    jest.spyOn(templates, 'originTemplates').mockImplementation(async (_tx, _school, _year, rows) => new Map(rows.map((row) => [row.id, part])));
    const answers: Array<[string, number, string[]]> = [];
    jest.spyOn(propagate, 'propagateTemplateChange').mockImplementation(async (_tx, before, _after, options) => {
      const own = [{ id: `own-${before.dayOfWeek}`, movedFromDate: day('2026-09-03') }];
      const rows = options.ahead ? options.ahead.flatMap((row) => (row.movedFromDate ? [{ id: row.id, movedFromDate: row.movedFromDate }] : [])) : own;
      const found = await options.originOf!(rows);
      answers.push([before.id, before.dayOfWeek, rows.filter((row) => found.has(row.id)).map((row) => row.id)]);
      return { moved: 0, removed: 0, cancelled: 0, movedIds: [], lostDayOperations: [], leftOpen: 0 };
    });

    await carryDraft(tx as unknown as PrismaClient, {
      schoolId: 'school',
      academicYearId: 'year',
      timezone: 'Europe/Stockholm',
      validFrom: '2026-10-01',
      validTo: '2027-06-11',
      masters: [master('whole', 'room-2'), master('b', 'room-2')] as never,
      now: new Date('2026-10-01T06:00:00.000Z'),
    });

    // The half's rows (on its weekday, 4) and the two lessons with a change: each is answered about every row it asked for.
    expect(answers).toHaveLength(3);
    expect(answers).toEqual(expect.arrayContaining([['whole', 4, ['own-4']], ['whole', 2, ['own-2']], ['b', 2, ['row-b']]]));
  });
});
