import { batchOf, beginBatch, endBatch, WriteBatch, type StoredLesson } from './write-batch';

const YEAR = '00000000-0000-4000-8000-0000000000a1';
const OTHER_YEAR = '00000000-0000-4000-8000-0000000000a2';

/** A lesson of the year as the batch keeps it: only what the reads below tell apart is set. */
function lesson(id: string, dayOfWeek: number, over: Partial<StoredLesson> = {}): StoredLesson {
  return { id, dayOfWeek, studentGroupId: 'g1', subjectId: 's1', teacherId: 't1', coTeacherId: null, extraGroups: [], ...over } as unknown as StoredLesson;
}

const ids = (lessons: ReadonlyArray<{ id: string }>): string[] => lessons.map((entry) => entry.id).sort();

describe('WriteBatch (Ta in reads what is the same for every lesson once)', () => {
  describe('the registry: a transaction has a batch only when Ta in begins one', () => {
    it('finds none for a transaction that never began one (the hand edit), and one for the transaction that did', () => {
      const handEdit = {};
      const taIn = {};
      expect(batchOf(handEdit)).toBeNull();
      const batch = beginBatch(taIn, { exclusive: true });
      expect(batchOf(taIn)).toBe(batch);
      expect(batch.exclusive).toBe(true);
      expect(batchOf(handEdit)).toBeNull();
    });

    it('is the transaction`s own: two transactions have two batches that share nothing', () => {
      const first = {};
      const second = {};
      const a = beginBatch(first, { exclusive: true });
      const b = beginBatch(second, { exclusive: false });
      expect(a).not.toBe(b);
      expect([a.exclusive, b.exclusive]).toEqual([true, false]);
      endBatch(first);
      expect(batchOf(first)).toBeNull();
      expect(batchOf(second)).toBe(b);
      endBatch(second);
    });
  });

  describe('the year`s lessons: read once, answered for every day, week and teacher', () => {
    it('reads the year once for the whole Ta in, whatever the days asked', async () => {
      const batch = new WriteBatch();
      const loadYear = jest.fn(async () => [lesson('a', 1), lesson('b', 2), lesson('c', 2)]);
      const loadDay = jest.fn(async () => []);
      const monday = await batch.dayLessons(YEAR, 1, [], loadDay, loadYear);
      const tuesday = await batch.dayLessons(YEAR, 2, [], loadDay, loadYear);
      expect([ids(monday), ids(tuesday)]).toEqual([['a'], ['b', 'c']]);
      expect(loadYear).toHaveBeenCalledTimes(1);
      expect(loadDay).not.toHaveBeenCalled();
    });

    it('leaves out the excluded ids, as the statement`s `NOT IN` does', async () => {
      const batch = new WriteBatch();
      const loadYear = async () => [lesson('a', 2), lesson('b', 2), lesson('c', 2)];
      expect(ids(await batch.dayLessons(YEAR, 2, ['b'], async () => [], loadYear))).toEqual(['a', 'c']);
      expect(ids(await batch.dayLessons(YEAR, 2, ['a', 'c', 'zz'], async () => [], loadYear))).toEqual(['b']);
    });

    it('answers like the base class when the caller has no read of the year (a reader that is not a Ta in`s)', async () => {
      const batch = new WriteBatch();
      const loadDay = jest.fn(async () => [lesson('x', 3)]);
      const first = await batch.dayLessons(YEAR, 3, [], loadDay);
      const second = await batch.dayLessons(YEAR, 3, [], loadDay);
      expect([ids(first), ids(second)]).toEqual([['x'], ['x']]);
      expect(loadDay).toHaveBeenCalledTimes(1); // memoised by the base class, as a file`s rows are
    });

    it('keeps the years apart', async () => {
      const batch = new WriteBatch();
      const loadYear = jest.fn(async () => [lesson('a', 1)]);
      const loadOther = jest.fn(async () => [lesson('o', 1)]);
      expect(ids(await batch.dayLessons(YEAR, 1, [], async () => [], loadYear))).toEqual(['a']);
      expect(ids(await batch.dayLessons(OTHER_YEAR, 1, [], async () => [], loadOther))).toEqual(['o']);
      expect([loadYear, loadOther].map((load) => load.mock.calls.length)).toEqual([1, 1]);
    });

    it('does not keep a read that failed: the next lesson reads again', async () => {
      const batch = new WriteBatch();
      const loadYear = jest.fn().mockRejectedValueOnce(new Error('connection lost')).mockResolvedValue([lesson('a', 1)]);
      await expect(batch.dayLessons(YEAR, 1, [], async () => [], loadYear)).rejects.toThrow('connection lost');
      expect(ids(await batch.dayLessons(YEAR, 1, [], async () => [], loadYear))).toEqual(['a']);
      expect(loadYear).toHaveBeenCalledTimes(2);
    });

    it('gives the lessons of a post (a class and a subject) and of the teachers (leading or alongside)', async () => {
      const batch = new WriteBatch();
      const all = [
        lesson('a', 1, { studentGroupId: 'g1', subjectId: 's1', teacherId: 't1' }),
        lesson('b', 2, { studentGroupId: 'g1', subjectId: 's2', teacherId: 't2' }),
        lesson('c', 3, { studentGroupId: 'g2', subjectId: 's1', teacherId: 't3', coTeacherId: 't1' }),
        lesson('d', 4, { studentGroupId: 'g1', subjectId: 's1', teacherId: null }),
      ];
      const loadYear = jest.fn(async () => all);
      expect(ids(await batch.postWeek(YEAR, 'g1', 's1', loadYear))).toEqual(['a', 'd']);
      expect(ids(await batch.teachersWeek(YEAR, ['t1'], loadYear))).toEqual(['a', 'c']);
      expect(ids(await batch.teachersWeek(YEAR, ['t2', 't3'], loadYear))).toEqual(['b', 'c']);
      expect(ids(await batch.teachersWeek(YEAR, [], loadYear))).toEqual([]);
      expect(loadYear).toHaveBeenCalledTimes(1);
    });

    it('counts a lesson in the post of every class that sits it (samläsning)', async () => {
      const batch = new WriteBatch();
      const loadYear = async () => [
        lesson('own', 1),
        lesson('read-with', 2, { studentGroupId: 'g2', extraGroups: [{ studentGroupId: 'g1' }] as StoredLesson['extraGroups'] }),
        lesson('other-subject', 3, { studentGroupId: 'g2', subjectId: 's2', extraGroups: [{ studentGroupId: 'g1' }] as StoredLesson['extraGroups'] }),
      ];
      expect(ids(await batch.postWeek(YEAR, 'g1', 's1', loadYear))).toEqual(['own', 'read-with']);
      expect(ids(await batch.postWeek(YEAR, 'g2', 's1', loadYear))).toEqual(['read-with']);
    });
  });

  describe('wrote: the year as the Ta in has made it', () => {
    const read = (batch: WriteBatch, day: number) => batch.dayLessons(YEAR, day, [], async () => [], async () => [lesson('old', 1)]);

    it('has a lesson the Ta in made in the day`s lessons that the next lesson is judged against', async () => {
      const batch = new WriteBatch();
      expect(ids(await read(batch, 1))).toEqual(['old']);
      await batch.wrote(YEAR, { ...lesson('new', 1), isParked: false });
      expect(ids(await read(batch, 1))).toEqual(['new', 'old']);
    });

    it('moves a lesson: gone from the day it stood on, there on the day it stands on', async () => {
      const batch = new WriteBatch();
      await read(batch, 1);
      await batch.wrote(YEAR, { ...lesson('old', 4), isParked: false });
      expect(ids(await read(batch, 1))).toEqual([]);
      expect(ids(await read(batch, 4))).toEqual(['old']);
    });

    it('takes a parked lesson out (a parked lesson occupies nothing) and puts it back when it is laid again', async () => {
      const batch = new WriteBatch();
      await read(batch, 1);
      await batch.wrote(YEAR, { ...lesson('old', 1), isParked: true });
      expect(ids(await read(batch, 1))).toEqual([]);
      await batch.wrote(YEAR, { ...lesson('old', 2), isParked: false });
      expect(ids(await read(batch, 2))).toEqual(['old']);
    });

    it('does not keep the flag the database keeps (isParked) in what the clash rule reads', async () => {
      const batch = new WriteBatch();
      await read(batch, 1);
      await batch.wrote(YEAR, { ...lesson('new', 1), isParked: false });
      const [kept] = await read(batch, 1).then((day) => day.filter((entry) => entry.id === 'new'));
      expect(kept).not.toHaveProperty('isParked');
    });

    it('touches nothing of a year that was not read: the database has the lesson when it is read', async () => {
      const batch = new WriteBatch();
      const loadYear = jest.fn(async () => [lesson('db', 1)]);
      await batch.wrote(YEAR, { ...lesson('new', 1), isParked: false });
      expect(loadYear).not.toHaveBeenCalled();
      expect(ids(await batch.dayLessons(YEAR, 1, [], async () => [], loadYear))).toEqual(['db']);
    });

    it('keeps the posts` and the teachers` weeks as the day`s: one store, three readers', async () => {
      const batch = new WriteBatch();
      const loadYear = async () => [lesson('old', 1, { studentGroupId: 'g1', subjectId: 's1', teacherId: 't1' })];
      expect(ids(await batch.postWeek(YEAR, 'g1', 's1', loadYear))).toEqual(['old']);
      await batch.wrote(YEAR, { ...lesson('new', 2, { studentGroupId: 'g1', subjectId: 's1', teacherId: 't2', coTeacherId: 't1' }), isParked: false });
      expect(ids(await batch.postWeek(YEAR, 'g1', 's1', loadYear))).toEqual(['new', 'old']);
      expect(ids(await batch.teachersWeek(YEAR, ['t1'], loadYear))).toEqual(['new', 'old']);
      await batch.wrote(YEAR, { ...lesson('new', 2), isParked: true });
      expect(ids(await batch.teachersWeek(YEAR, ['t2'], loadYear))).toEqual([]);
    });
  });

  describe('once: what no lesson of the Ta in can change is read the first time and kept (ConflictReads`s memory)', () => {
    it('answers a fact from memory the second time it is asked, and a different key separately', async () => {
      const batch = new WriteBatch();
      const read = jest.fn(async () => 'rules');
      expect(await batch.once('rules|y1', read)).toBe('rules');
      expect(await batch.once('rules|y1', read)).toBe('rules');
      await batch.once('rules|y2', read);
      expect(read).toHaveBeenCalledTimes(2);
    });
  });
});
