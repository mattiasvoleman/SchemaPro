import type { PlacementLock } from '../common/placement-locks';
import type { ClosedWeeks } from '../calendar/school-weeks';
import { newRowClashes } from './row-clashes';
import { rowsTakenByCut, type CutLessonOfPlacement } from './teacher-handover.placements';

/*
 * TWO FÖRLÄGGNINGAR OF THE SUCCESSOR'S AT ONE TIME (L2e, g830 M1): the pairs the handover makes, and the rows a cut takes away with it. The same rule against Generera is held in
 * scripts/test/probe-overlamning.ts.
 */

const row = (id: string, teacherId: string | undefined, over: Partial<PlacementLock> = {}): PlacementLock => ({
  id,
  dayOfWeek: 1,
  startMinutes: 600,
  endMinutes: 660,
  groupIds: ['g-7a'],
  subjectId: 's-ma',
  ...(teacherId ? { teacherId } : {}),
  subjectName: 'Matematik',
  groupName: '7A',
  ...over,
});

const none = async (): Promise<ClosedWeeks | null> => null;
/** The handover gives `to` every row that had `from`. */
const after = (before: PlacementLock[], moving: string[]): PlacementLock[] => before.map((entry) => (moving.includes(entry.id) ? { ...entry, teacherId: 'to' } : entry));
const pairs = async (before: PlacementLock[], moving: string[], closed = none) =>
  (await newRowClashes(before, after(before, moving), 'to', closed)).map(({ moved, other }) => `${moved.id}+${other.id}`);

describe('newRowClashes', () => {
  it('names a moved förläggning with the one the successor holds then, the moved one first', async () => {
    expect(await pairs([row('row:theirs', 'to'), row('row:mine', 'from', { startMinutes: 630, endMinutes: 690 })], ['row:mine'])).toEqual(['row:mine+row:theirs']);
  });

  it('tells nothing of another day, of hours that only touch, or of another teacher', async () => {
    const before = [row('row:mine', 'from'), row('row:tue', 'to', { dayOfWeek: 2 }), row('row:after', 'to', { startMinutes: 660, endMinutes: 720 }), row('row:third', 'third')];
    expect(await pairs(before, ['row:mine'])).toEqual([]);
  });

  it('counts a co-teacher on either side', async () => {
    const before = [row('row:mine', 'from'), row('row:co', 'third', { coTeacherId: 'to' })];
    expect(await pairs(before, ['row:mine'])).toEqual(['row:mine+row:co']);
  });

  it('tells nothing of a pair that shared a teacher already', async () => {
    const before = [row('row:a', 'from'), row('row:b', 'third', { coTeacherId: 'from' })];
    const both = before.map((entry) => ({ ...entry, coTeacherId: 'to' }));
    expect(await newRowClashes(before, both, 'to', none)).toEqual([]);
  });

  it('tells nothing of weeks that never meet: odd and even, or one part of the year and another', async () => {
    const window = (startDate: string | null, endDate: string | null, recurrence: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS') => ({ window: { startDate, endDate, recurrence } });
    expect(await pairs([row('row:mine', 'from', window(null, null, 'ODD_WEEKS')), row('row:theirs', 'to', window(null, null, 'EVEN_WEEKS'))], ['row:mine'])).toEqual([]);
    expect(await pairs([row('row:mine', 'from', window(null, '2026-12-18', 'ALL_WEEKS')), row('row:theirs', 'to', window('2027-01-11', null, 'ALL_WEEKS'))], ['row:mine'])).toEqual([]);
  });

  it('asks the closed weeks only where a pair shares the clock, and drops a pair that meets in them alone', async () => {
    const closed = jest.fn(async (): Promise<ClosedWeeks | null> => ({ from: '2026-08-17', to: '2027-06-11', mondays: new Set(['2027-01-04']) }));
    await pairs([row('row:mine', 'from'), row('row:later', 'to', { startMinutes: 720, endMinutes: 780 })], ['row:mine'], closed);
    expect(closed).not.toHaveBeenCalled();
    const before = [
      row('row:mine', 'from', { window: { startDate: null, endDate: '2027-01-08', recurrence: 'ALL_WEEKS' } }),
      row('row:theirs', 'to', { window: { startDate: '2027-01-04', endDate: null, recurrence: 'ALL_WEEKS' } }),
    ];
    expect(await pairs(before, ['row:mine'], closed)).toEqual([]);
    expect(await pairs(before, ['row:mine'])).toEqual(['row:mine+row:theirs']);
  });
});

describe('rowsTakenByCut', () => {
  const lesson = (over: Partial<CutLessonOfPlacement> = {}): CutLessonOfPlacement => ({
    id: 'l-1',
    studentGroupId: 'g-7a',
    subjectId: 's-ma',
    dayOfWeek: 1,
    startTime: new Date('1970-01-01T10:00:00.000Z'),
    endTime: new Date('1970-01-01T11:00:00.000Z'),
    recurrence: 'ALL_WEEKS',
    roomId: 'r-1',
    teacherId: 'from',
    fromPlacement: true,
    ...over,
  });

  it('takes the post’s own row in the lesson’s slot, one for one lesson', () => {
    const rows = [row('row:1', 'from'), row('row:2', 'from'), row('row:later', 'from', { startMinutes: 720, endMinutes: 780 })];

    expect([...rowsTakenByCut(rows, [lesson()], 'to')]).toEqual(['row:1']);
    expect([...rowsTakenByCut(rows, [lesson(), lesson({ id: 'l-2' })], 'to')].sort()).toEqual(['row:1', 'row:2']);
  });

  it('leaves a row the lesson has moved from, or one with another room', () => {
    const rows = [row('row:1', 'from', { roomId: 'r-2' }), row('row:2', 'from', { dayOfWeek: 3 })];

    expect([...rowsTakenByCut(rows, [lesson()], 'to')]).toEqual([]);
  });

  it('takes the whole card of a block’s förläggning, and no other card', () => {
    const block = { blockId: 'b-1' };
    const rows = [
      row('row:card:post-7a', 'from', block),
      row('row:card:post-7b', 'third', { ...block, groupIds: ['g-7b'] }),
      row('row:other:post-7a', 'from', { ...block, dayOfWeek: 2 }),
    ];

    expect([...rowsTakenByCut(rows, [lesson()], 'to')].sort()).toEqual(['row:card:post-7a', 'row:card:post-7b']);
  });
});
