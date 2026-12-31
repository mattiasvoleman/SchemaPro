import type { PrismaClient } from '@prisma/client';
import { createTxMock } from '../../test/utils/prisma-mock';
import * as published from './published-grundschema';
import { originTemplates, outsideTheLesson, publishedTemplates } from './published-templates';

/*
 * Which published lesson a pass runs by, where the pass stands outside its own lesson's dates (another half of a cut lesson may run there) or was moved from a day that has passed
 * (the part of that day, followed up the chain of cuts). scripts/test/probe-pass-foljer.ts runs the same through a database; these are the edges it did not (g850b L4).
 */

const day = (date: string) => new Date(`${date}T00:00:00.000Z`);
const time = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const slot = { dayOfWeek: 2, startTime: time('08:00'), endTime: time('09:00'), recurrence: 'ALL_WEEKS', roomId: null, teacherId: 'teacher', coTeacherId: null };
type Raw = { strings?: readonly string[] };
const textOf = (query: Raw) => (query.strings ?? []).join('?');

describe('a pass outside its lesson\'s dates, and the other halves of the cut', () => {
  /** The template the grundschema answers for a pass of lesson `a` that stands after `a` has ended, when `b`, cut from it, runs there. */
  const markedWith = async (other: { isParked: boolean }) => {
    const tx = createTxMock();
    const a = { id: 'a', splitOfId: null, startDate: null, endDate: day('2096-10-09'), isParked: false };
    const b = { id: 'b', splitOfId: 'a', startDate: day('2096-10-13'), endDate: null, ...other };
    tx['publicationPendingRemoval']!['findMany']!.mockResolvedValue([]);
    tx['masterLesson']!['findUnique']!.mockResolvedValue({ subjectId: 'subject', studentGroupId: 'class' });
    tx['masterLesson']!['findMany']!.mockImplementation(async ({ where }: { where: { id?: unknown } }) =>
      where.id ? [{ ...slot, id: 'a', updatedAt: day('2096-08-01'), startDate: a.startDate, endDate: a.endDate, isParked: false }] : [a, b],
    );
    const found = await publishedTemplates(tx as unknown as PrismaClient, 'school', 'year', [{ id: 'pass', date: day('2096-10-16'), masterLessonId: 'a' }]);
    return outsideTheLesson(found.get('pass')!, day('2096-10-16'));
  };

  it('is inside the lesson where a half of it runs', async () => {
    expect(await markedWith({ isParked: false })).toBe(false);
  });

  it('is outside it where the only half that would run there is parked: it runs on no day', async () => {
    expect(await markedWith({ isParked: true })).toBe(true);
  });
});

describe('the part of the day a pass was moved from, in Utkast', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is followed up a chain of cuts as far as the part has a lesson: a lesson cut from one cut from the one that was published', async () => {
    const tx = createTxMock();
    tx.$queryRaw.mockImplementation(async (query: Raw) => {
      if (/SELECT app\.school_today\(\)::text AS "today"/.test(textOf(query))) return [{ today: '2096-10-01' }];
      return /school_publish_mode/.test(textOf(query)) ? [{ mode: 'DRAFT' }] : [];
    });
    jest.spyOn(published, 'snapshotRanges').mockResolvedValue([{ id: 'publication', publishedAt: day('2096-08-01'), validFrom: '2096-08-01', validTo: '2097-06-30' }]);
    tx['publicationPendingRemoval']!['findMany']!.mockResolvedValue([]);
    // The part has lesson `a` alone; `c` was cut from `b`, which was cut from `a`, both after it was published.
    tx['publishedLesson']!['findMany']!.mockImplementation(async ({ where }: { where: { masterLessonId?: { in: string[] } } }) =>
      where.masterLessonId?.in.includes('a') ? [{ ...slot, masterLessonId: 'a', startDate: null, endDate: null }] : [],
    );
    const cutFrom: Record<string, string> = { c: 'b', b: 'a' };
    tx['masterLesson']!['findMany']!.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.flatMap((id) => (cutFrom[id] ? [{ id, splitOfId: cutFrom[id] }] : [])),
    );
    tx['user']!['findMany']!.mockResolvedValue([{ id: 'teacher' }]);

    const found = await originTemplates(tx as unknown as PrismaClient, 'school', 'year', [
      { id: 'pass', movedFromDate: day('2096-09-08'), masterLessonId: 'c' },
    ]);

    expect(found.get('pass')).toMatchObject({ teacherId: 'teacher' });
  });
});
