import { countedByRowOf, type PlacementLock, type WrittenLesson } from '../common/placement-locks';
import { unwrittenRowsOf, type WrittenStanding } from './unwritten-rows';

/*
 * The förläggningar the board draws as cards (L2e): every row but those a lesson written from them stands for on the board just as the row says.
 */

const row = (id: string, over: Partial<PlacementLock> = {}): PlacementLock => ({
  id,
  dayOfWeek: 1,
  startMinutes: 480,
  endMinutes: 540,
  groupIds: ['g-7a'],
  subjectId: 's-ma',
  subjectName: 'Matematik',
  groupName: '7A',
  postId: 'post-1',
  teacherId: 't-anna',
  ...over,
});

const read = (placements: PlacementLock[], counted: Array<[string, string]> = []) => ({ placements, countedByRow: new Map(counted) });

const lesson = (id: string, over: Partial<WrittenStanding> = {}): WrittenStanding => ({
  id,
  studentGroupId: 'g-7a',
  subjectId: 's-ma',
  dayOfWeek: 1,
  startMinutes: 480,
  endMinutes: 540,
  recurrence: 'ALL_WEEKS',
  ...over,
});

describe('unwrittenRowsOf', () => {
  it('draws a row no lesson was written from, with what the row says', () => {
    const cards = unwrittenRowsOf(read([row('row:1', { roomId: 'r-1', coTeacherId: 't-bo' })]), []);

    expect(cards).toEqual([
      {
        id: 'row:1',
        postId: 'post-1',
        blockId: null,
        studentGroupId: 'g-7a',
        subjectId: 's-ma',
        teacherId: 't-anna',
        coTeacherId: 't-bo',
        roomId: 'r-1',
        dayOfWeek: 1,
        startMinutes: 480,
        endMinutes: 540,
        recurrence: 'ALL_WEEKS',
        startDate: null,
        endDate: null,
        moved: false,
      },
    ]);
  });

  it('says the weeks and the dates of a row that has them, and nulls for what it lacks', () => {
    const [card] = unwrittenRowsOf(read([row('row:1', { teacherId: undefined, window: { startDate: '2026-08-17', endDate: '2026-12-18', recurrence: 'ODD_WEEKS' } })]), []);

    expect(card).toMatchObject({ teacherId: null, coTeacherId: null, roomId: null, recurrence: 'ODD_WEEKS', startDate: '2026-08-17', endDate: '2026-12-18' });
  });

  it('draws nothing for a row a lesson stands for on its day, at its time, for its length and in its weeks, whoever teaches it since and whatever its dates', () => {
    expect(unwrittenRowsOf(read([row('row:1', { teacherId: 't-new', roomId: 'r-9', window: { startDate: '2026-08-17', endDate: '2026-12-18', recurrence: 'ALL_WEEKS' } })], [['l-1', 'row:1']]), [lesson('l-1')])).toEqual([]);
  });

  it('draws the row moved to another day, time, length or weeks where it now says, and says that a lesson is left behind', () => {
    for (const over of [{ dayOfWeek: 3 }, { startMinutes: 495 }, { endMinutes: 570 }, { window: { startDate: null, endDate: null, recurrence: 'ODD_WEEKS' as const } }]) {
      const cards = unwrittenRowsOf(read([row('row:1', over)], [['l-1', 'row:1']]), [lesson('l-1')]);

      expect(cards.map((card) => [card.id, card.moved])).toEqual([['row:1', true]]);
    }
  });

  it('draws the row of a lesson on the tray, or one a person has taken over, as one never written', () => {
    // Neither is among the lessons written and standing, though the count still names a row for the one on the tray.
    const cards = unwrittenRowsOf(read([row('row:1')], [['l-1', 'row:1']]), []);

    expect(cards.map((card) => card.moved)).toEqual([false]);
  });

  it('needs a lesson for each of two rows at one place, and reads a lesson where it stands whatever row it was counted for', () => {
    const rows = [row('row:1'), row('row:2'), row('row:3', { dayOfWeek: 3 })];

    // One lesson at Monday 08:00, counted for the Wednesday row: it stands for the first Monday row, and the Wednesday row was never written.
    expect(unwrittenRowsOf(read(rows, [['l-1', 'row:3']]), [lesson('l-1')]).map((card) => [card.id, card.moved])).toEqual([
      ['row:2', false],
      ['row:3', false],
    ]);
  });

  it('does not call a lesson left behind while it stands at a row’s place, as the second half of one cut by a handover does', () => {
    const rows = [row('row:1'), row('row:2', { dayOfWeek: 3 })];

    expect(unwrittenRowsOf(read(rows, [['l-1', 'row:1'], ['l-2', 'row:2']]), [lesson('l-1'), lesson('l-2')]).map((card) => [card.id, card.moved])).toEqual([['row:2', false]]);
  });

  it('says a förläggning is moved though the count names another row, as it does when the post has changed teacher since', () => {
    // Written Monday and Tuesday with one teacher; the post then got another, and Monday's förläggning was moved to Wednesday. The count pairs Monday's lesson with Tuesday's row.
    const rows = [row('row:3', { dayOfWeek: 3, teacherId: 't-bo' }), row('row:2', { dayOfWeek: 2, teacherId: 't-bo' })];
    const cards = unwrittenRowsOf(read(rows, [['l-1', 'row:2'], ['l-2', 'row:3']]), [lesson('l-1'), lesson('l-2', { dayOfWeek: 2 })]);

    expect(cards.map((card) => [card.id, card.moved])).toEqual([['row:3', true]]);
  });

  it('says it of as many of the post’s cards as lessons are left behind, the card the count names first', () => {
    // Wednesday's förläggning was never written; Monday's lesson is left behind by the one now on Friday.
    const rows = [row('row:3', { dayOfWeek: 3 }), row('row:5', { dayOfWeek: 5 })];

    const cards = unwrittenRowsOf(read(rows, [['l-1', 'row:5']]), [lesson('l-1')]);

    expect(cards.map((card) => [card.id, card.moved])).toEqual([
      ['row:3', false],
      ['row:5', true],
    ]);
  });

  // The count's own pairs: Monday's and Tuesday's lessons as written, the post changed since, and Monday's förläggning moved to Wednesday.
  it.each([
    ['teacher', { teacherId: 't-cia' }],
    ['medlärare', { coTeacherId: 't-cia' }],
    ['term', { window: { startDate: '2027-01-11', endDate: '2027-06-11', recurrence: 'ALL_WEEKS' as const } }],
  ])('says a förläggning is moved though the post has another %s since', (_what, now) => {
    const term = { startDate: '2026-08-17', endDate: '2026-12-18' };
    const written = (id: string, dayOfWeek: number): WrittenLesson => ({
      id,
      dayOfWeek,
      groupId: 'g-7a',
      subjectId: 's-ma',
      startMinutes: 480,
      endMinutes: 540,
      recurrence: 'ALL_WEEKS',
      ...term,
      teacherId: 't-anna',
      coTeacherId: 't-bo',
      parked: false,
    });
    const after = (id: string, dayOfWeek: number) => row(id, { dayOfWeek, coTeacherId: 't-bo', window: { ...term, recurrence: 'ALL_WEEKS' }, ...now });
    const rows = [after('row:3', 3), after('row:2', 2)];
    const counted = countedByRowOf(rows, [written('l-1', 1), written('l-2', 2)]);
    // The count names Tuesday's row for Monday's lesson: the row a lesson stands for.
    expect(counted.get('l-1')).toBe('row:2');

    const cards = unwrittenRowsOf({ placements: rows, countedByRow: counted }, [lesson('l-1'), lesson('l-2', { dayOfWeek: 2 })]);

    expect(cards.map((card) => [card.id, card.moved])).toEqual([['row:3', true]]);
  });

  it('draws one card for each member of a block’s förläggning, ordered by day, time and row', () => {
    const block = { blockId: 'b-1', pinned: true };
    const cards = unwrittenRowsOf(
      read([
        row('row:bp:post-2', { ...block, postId: 'post-2', groupIds: ['g-7b'], dayOfWeek: 2 }),
        row('row:9', { startMinutes: 600, endMinutes: 660 }),
        row('row:bp:post-1', { ...block, dayOfWeek: 2 }),
        row('row:2'),
      ]),
      [],
    );

    expect(cards.map((card) => [card.id, card.blockId, card.studentGroupId])).toEqual([
      ['row:2', null, 'g-7a'],
      ['row:9', null, 'g-7a'],
      ['row:bp:post-1', 'b-1', 'g-7a'],
      ['row:bp:post-2', 'b-1', 'g-7b'],
    ]);
  });
});
