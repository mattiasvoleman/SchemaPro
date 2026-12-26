import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import * as holds from '../calendar/hold-lesson-rows';
import { carryDraft, type DraftWindow } from './draft-publish';
import * as published from './published-grundschema';

/*
 * WHICH LESSONS carryDraft HOLDS before its first write (hold-lesson-rows.ts, holdRowsForCarry). A lesson written without being in the hold is written without
 * the order the hold gives (a writer that holds rows of two lessons then meets the publication crosswise: 40P01), and nothing else says so: scripts/test/probe-radlas.ts
 * (rl-f) moves two lessons and no more. The hold is stopped at its call, with what it was asked to hold, so that nothing after it has to be answered.
 */

class Held extends Error {
  constructor(readonly carried: { masterLessonIds: readonly string[] }) {
    super('held');
  }
}

const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const master = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  academicYearId: 'year',
  subjectId: 'subject',
  studentGroupId: 'class',
  teacherId: 'teacher',
  coTeacherId: null,
  roomId: null,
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
  ...over,
});
/** The lesson as the snapshot of the last publication has it: what the master was then. */
const snapshotOf = (lesson: ReturnType<typeof master>, over: Record<string, unknown> = {}) => ({
  masterLessonId: lesson.id,
  subjectId: lesson.subjectId,
  studentGroupId: lesson.studentGroupId,
  teacherId: lesson.teacherId,
  coTeacherId: lesson.coTeacherId,
  roomId: lesson.roomId,
  dayOfWeek: lesson.dayOfWeek,
  startTime: lesson.startTime,
  endTime: lesson.endTime,
  recurrence: lesson.recurrence,
  startDate: lesson.startDate,
  endDate: lesson.endDate,
  isParked: false,
  splitOfId: null,
  extraGroupIds: [],
  studentIds: [],
  ...over,
});

describe('carryDraft: the lessons it holds before its first write', () => {
  const now = new Date('2026-10-01T06:00:00.000Z');
  const heldBy = async (masters: Array<ReturnType<typeof master>>, snapshot: Array<ReturnType<typeof snapshotOf>>): Promise<string[]> => {
    const tx = createTxMock();
    jest.spyOn(published, 'snapshotRanges').mockResolvedValue([{ id: 'publication', publishedAt: new Date('2026-08-01T00:00:00.000Z'), validFrom: '2026-08-01', validTo: '2027-06-30' }]);
    tx['publishedLesson']!['findMany']!.mockResolvedValue(snapshot);
    tx['availabilityConstraint']!['findMany']!.mockResolvedValue([]);
    tx['schoolBreak']!['findMany']!.mockResolvedValue([]);
    tx['studentGroup']!['findMany']!.mockResolvedValue([]);
    jest.spyOn(holds, 'holdRowsForCarry').mockImplementation(async (_tx, carried) => {
      throw new Held(carried);
    });
    const window: DraftWindow = { schoolId: 'school', academicYearId: 'year', timezone: 'Europe/Stockholm', validFrom: '2026-10-01', validTo: '2027-06-11', masters: masters as never, now };
    const stopped = await carryDraft(tx as unknown as PrismaClient, window).then(
      () => null,
      (error: unknown) => error,
    );
    expect(stopped).toBeInstanceOf(Held);
    return [...(stopped as Held).carried.masterLessonIds].sort();
  };
  afterEach(() => jest.restoreAllMocks());

  it('holds the lessons whose time, day, room or teacher the draft has changed, and not those it has not', async () => {
    const moved = master('a', { dayOfWeek: 3 });
    const same = master('b');
    expect(await heldBy([moved, same], [snapshotOf(master('a')), snapshotOf(same)])).toEqual(['a']);
  });

  it('holds a lesson whose co-teacher alone the draft has changed: its rows are given the new one', async () => {
    const taught = master('e', { coTeacherId: 'beside' });
    expect(await heldBy([taught], [snapshotOf(master('e'))])).toEqual(['e']);
  });

  it('holds a lesson whose extra classes or named pupils alone have changed: its rows are rewritten', async () => {
    const audience = master('c', { extraGroups: [{ studentGroupId: 'other' }] });
    expect(await heldBy([audience], [snapshotOf(master('c'))])).toEqual(['c']);
    const pupils = master('d', { participants: [{ studentId: 'pupil' }] });
    expect(await heldBy([pupils], [snapshotOf(master('d'))])).toEqual(['d']);
  });

  it('holds a half that was cut from a lesson with the lesson it was cut from: the rows of the lesson in the half\'s weeks are moved to the half', async () => {
    const donor = master('donor', { endDate: new Date('2026-12-18T00:00:00.000Z') });
    const half = master('half', { splitOfId: 'donor', startDate: new Date('2027-01-11T00:00:00.000Z') });
    expect(await heldBy([donor, half], [snapshotOf(master('donor'))])).toEqual(['donor', 'half']);
  });

  it('holds a half the draft has put together again with the lesson that took it back: its rows are given to the lesson', async () => {
    const donor = master('whole');
    const gone = snapshotOf(master('gone'), { splitOfId: 'whole' });
    expect(await heldBy([donor], [snapshotOf(master('whole')), gone])).toEqual(['gone', 'whole']);
  });
});
