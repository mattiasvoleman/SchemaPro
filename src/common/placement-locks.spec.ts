import { apartOf, countedByRowOf, pairsOf, placedOfData, placementLockOfRow, rowParams, rowsBeside, ruledWeeksOf, type PlacementLock, type PlacementRow, type WrittenLesson } from './placement-locks';

/*
 * A lesson Generera wrote from a förläggning is counted by the row and not beside it (g819 L7: a förläggning moved after it was written was counted twice). Which row counts which lesson is
 * asked here: by class, subject and length, and then by what the two say. Never by their ids.
 */

const clock = (minutes: number): Date => new Date(Date.UTC(1970, 0, 1, 0, minutes));

const row = (id: string, patch: Partial<PlacementRow> = {}): PlacementLock =>
  placementLockOfRow({
    id,
    dayOfWeek: 1,
    startTime: clock(8 * 60),
    minutes: 60,
    recurrence: 'ALL_WEEKS',
    studentGroupId: '7a',
    subjectId: 'ma',
    teacherId: 'anna',
    startDate: null,
    endDate: null,
    ...patch,
  });

const written = (id: string, patch: Partial<WrittenLesson> = {}): WrittenLesson => ({
  id,
  dayOfWeek: 1,
  groupId: '7a',
  subjectId: 'ma',
  startMinutes: 8 * 60,
  endMinutes: 9 * 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  teacherId: 'anna',
  coTeacherId: null,
  parked: false,
  ...patch,
});

const pairs = (rows: readonly PlacementLock[], lessons: readonly WrittenLesson[]): string[] =>
  [...countedByRowOf(rows, lessons)].map(([lesson, counted]) => `${lesson}>${counted.replace('row:', '')}`).sort();

describe('countedByRowOf, which förläggning counts a written lesson', () => {
  it('counts a lesson by the row that says what it does', () => {
    expect(pairs([row('r')], [written('l')])).toEqual(['l>r']);
  });

  it('counts a lesson by its row though the förläggning was moved after it was written', () => {
    expect(pairs([row('r', { dayOfWeek: 3, startTime: clock(10 * 60) })], [written('l')])).toEqual(['l>r']);
  });

  it('counts a lesson left with a teacher who has handed the post over', () => {
    expect(pairs([row('r', { teacherId: 'bo' })], [written('l')])).toEqual(['l>r']);
  });

  it('counts a lesson though the post was given other dates', () => {
    expect(pairs([row('r', { startDate: new Date('2026-08-17'), endDate: new Date('2026-12-18') })], [written('l')])).toEqual(['l>r']);
  });

  it('counts no lesson of another subject or class', () => {
    expect(pairs([row('r', { subjectId: 'en' })], [written('l')])).toEqual([]);
    expect(pairs([row('r', { studentGroupId: '7b' })], [written('l')])).toEqual([]);
  });

  it('counts a lesson of another length too, and lets the length choose between rows that agree as much', () => {
    expect(pairs([row('r', { minutes: 45 })], [written('l')])).toEqual(['l>r']);
    expect(pairs([row('short', { dayOfWeek: 2, minutes: 45 }), row('long', { dayOfWeek: 3 })], [written('l')])).toEqual(['l>long']);
    // The time the lesson stands at is asked before the length.
    expect(pairs([row('here', { minutes: 45 }), row('there', { dayOfWeek: 3 })], [written('l')])).toEqual(['l>here']);
  });

  it('gives two rows of one time their own lessons by teacher, and by weeks', () => {
    // A shared post's two teachers at once, and an odd and an even week's förläggning at one time: the day and the time alone choose the first of the two.
    expect(pairs([row('annas'), row('bos', { teacherId: 'bo' })], [written('l', { teacherId: 'bo' })])).toEqual(['l>bos']);
    expect(pairs([row('even', { recurrence: 'EVEN_WEEKS' }), row('odd', { recurrence: 'ODD_WEEKS' })], [written('l', { recurrence: 'ODD_WEEKS' })])).toEqual(['l>odd']);
  });

  it('leaves the lesson whose row is gone, and gives the row left to the lesson that says it', () => {
    const lessons = [written('monday'), written('tuesday', { dayOfWeek: 2 })];
    expect(pairs([row('r', { dayOfWeek: 2 })], lessons)).toEqual(['tuesday>r']);
  });

  it('gives each teacher of a shared post their own row when both förläggningar were moved', () => {
    const rows = [row('annas', { dayOfWeek: 4 }), row('bos', { dayOfWeek: 3, teacherId: 'bo' })];
    const lessons = [written('anna'), written('bo', { dayOfWeek: 2, teacherId: 'bo' })];
    expect(pairs(rows, lessons)).toEqual(['anna>annas', 'bo>bos']);
  });

  it('gives a pair of odd and even weeks its own rows', () => {
    const rows = [row('odd', { dayOfWeek: 5, recurrence: 'ODD_WEEKS' }), row('even', { recurrence: 'EVEN_WEEKS' })];
    const lessons = [written('l-even', { recurrence: 'EVEN_WEEKS' }), written('l-odd', { recurrence: 'ODD_WEEKS' })];
    expect(pairs(rows, lessons)).toEqual(['l-even>even', 'l-odd>odd']);
  });

  it('serves the board before the tray', () => {
    // The row was moved back to where the lesson on the tray was; the one on the board is still the one a row must count, or it is counted beside the row.
    const lessons = [written('tray', { parked: true }), written('board', { dayOfWeek: 2 })];
    expect(pairs([row('r')], lessons)).toEqual(['board>r']);
    expect(pairs([row('r'), row('s', { dayOfWeek: 2 })], lessons)).toEqual(['board>s', 'tray>r']);
  });

  it('counts each row once', () => {
    expect(pairs([row('r')], [written('one'), written('two')])).toHaveLength(1);
  });

  it('answers the same whatever the order it reads in and whatever the ids are', () => {
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
    const shuffled = <T>(values: readonly T[]): T[] => {
      const out = [...values];
      for (let at = out.length - 1; at > 0; at--) {
        const other = Math.floor(next() * (at + 1));
        [out[at], out[other]] = [out[other]!, out[at]!];
      }
      return out;
    };
    for (let round = 0; round < 400; round++) {
      const slot = () => ({ day: pick([1, 2]), start: pick([480, 540]), teacher: pick(['anna', 'bo']), weeks: pick(['ALL_WEEKS', 'ODD_WEEKS'] as const), group: pick(['7a', '7b']) });
      const rowSlots = Array.from({ length: 1 + Math.floor(next() * 4) }, slot);
      const lessonSlots = Array.from({ length: 1 + Math.floor(next() * 4) }, () => ({ ...slot(), parked: next() < 0.2 }));
      // What the paired say, not who they are: the ids are dealt again and the lists read in another order, and the same contents are paired.
      const said = (rowIds: readonly number[], lessonIds: readonly number[]): string[] => {
        const rows = rowSlots.map((s, at) => row(`${rowIds[at]}`, { dayOfWeek: s.day, startTime: clock(s.start), teacherId: s.teacher, recurrence: s.weeks, studentGroupId: s.group }));
        const lessons = lessonSlots.map((s, at) =>
          written(`${lessonIds[at]}`, { dayOfWeek: s.day, startMinutes: s.start, endMinutes: s.start + 60, teacherId: s.teacher, recurrence: s.weeks, groupId: s.group, parked: s.parked }),
        );
        const counted = countedByRowOf(shuffled(rows), shuffled(lessons));
        return [...counted]
          .map(([lessonId, rowId]) => `${JSON.stringify(lessonSlots[lessonIds.indexOf(Number(lessonId))])}>${JSON.stringify(rowSlots[rowIds.indexOf(Number(rowId.slice(4)))])}`)
          .sort();
      };
      const rowIds = rowSlots.map((_, at) => at);
      const lessonIds = lessonSlots.map((_, at) => at);
      const first = said(rowIds, lessonIds);
      expect(said(shuffled(rowIds), shuffled(lessonIds))).toEqual(first);
      // Every lesson of a class is counted while the class has a row left.
      const countOf = (values: ReadonlyArray<{ group: string }>, group: string) => values.filter((v) => v.group === group).length;
      expect(first).toHaveLength(['7a', '7b'].reduce((sum, group) => sum + Math.min(countOf(rowSlots, group), countOf(lessonSlots, group)), 0));
    }
  });
});

describe('the two weeks a rule is held in', () => {
  const apart = (patch: Partial<WrittenLesson>, over: Partial<PlacementRow> = {}): string[] => {
    const rows = [row('r', over)];
    const lessons = [written('l', patch)];
    return [...apartOf(rows, lessons, countedByRowOf(rows, lessons))];
  };

  it('holds a lesson apart from its row when they do not say the same, and when it is on the tray', () => {
    expect(apart({})).toEqual([]);
    for (const patch of [{ dayOfWeek: 2 }, { startMinutes: 540, endMinutes: 600 }, { endMinutes: 520 }, { teacherId: 'bo' }, { coTeacherId: 'bo' }, { recurrence: 'ODD_WEEKS' }, { startDate: '2026-08-17' }, { parked: true }] as const) {
      expect([patch, apart(patch)]).toEqual([patch, ['l']]);
    }
  });

  const weeks = (isApart: boolean, changed: Array<string | null> = []) =>
    ruledWeeksOf(pairsOf(new Map([['l', 'row:r']]), new Set(isApart ? ['l'] : [])))(changed).map((week) => [week.key.split(':')[0], ...['l', 'row:r', 'other', 'row:s'].filter((id) => !week.skips(id))]);
  const NEXT = ['NEXT', 'row:r', 'other', 'row:s'];
  const NOW = ['NOW', 'l', 'other', 'row:s'];

  it('asks the week Generera lays alone while every pair says the same and none is changed', () => {
    expect(weeks(false)).toEqual([NEXT]);
    expect(weeks(false, ['other', null])).toEqual([NEXT]);
  });

  it('asks the week on the board too when a pair does not say the same, or the change moves a lesson of one', () => {
    expect(weeks(true)).toEqual([NEXT, NOW]);
    expect(weeks(false, ['l'])).toEqual([NEXT, NOW]);
  });

  it('counts a pair that says the same as its förläggning on the board too, unless the change moves its lesson', () => {
    const asked = ruledWeeksOf(
      pairsOf(
        new Map([
          ['same', 'row:a'],
          ['gone', 'row:b'],
        ]),
        new Set(['gone']),
      ),
    );
    const counted = (changed: string[]) => asked(changed).map((week) => ['same', 'row:a', 'gone', 'row:b'].filter((id) => !week.skips(id)));
    expect(counted([])).toEqual([
      ['row:a', 'row:b'],
      ['row:a', 'gone'],
    ]);
    expect(counted(['same'])).toEqual([
      ['row:a', 'row:b'],
      ['same', 'gone'],
    ]);
    // What a caller has put together for one of them is not handed to the other.
    expect(asked([])[1]!.key).not.toBe(asked(['same'])[1]!.key);
    expect(asked(['same', 'same', 'other'])[1]!.key).toBe(asked(['same'])[1]!.key);
  });

  it('has one week at a school with no förläggning written in', () => {
    expect(ruledWeeksOf(pairsOf(undefined, undefined))(['l']).map((week) => [week.key, week.skips('l')])).toEqual([['NEXT', false]]);
  });
});

describe('the clash rule against a förläggning (L2e)', () => {
  const laid = row('r', { dayOfWeek: 1, startTime: clock(8 * 60), teacherId: 'anna', subjectName: 'Matematik', groupName: '7A', postId: 'post' });
  const standing = (over: Record<string, unknown> = {}) => ({
    id: 'l',
    dayOfWeek: 1,
    startMinutes: 480,
    endMinutes: 540,
    recurrence: 'ALL_WEEKS' as const,
    startDate: null,
    endDate: null,
    teacherId: 'anna',
    coTeacherId: null,
    roomId: null,
    ...over,
  });
  const placed = (counted: Array<[string, string]>) => ({ placements: [laid], countedByRow: new Map(counted) });

  it('leaves out the row the candidate is counted by', () => {
    expect(rowsBeside(placed([['mine', laid.id]]), 1, 'mine', [])).toEqual([]);
    expect(rowsBeside(placed([['mine', laid.id]]), 1, 'other', [])).toEqual([laid]);
  });

  it('leaves out a row a standing counted lesson stands for just as it says, and keeps it where the lesson says something else', () => {
    expect(rowsBeside(placed([['l', laid.id]]), 1, null, [standing()])).toEqual([]);
    expect(rowsBeside(placed([['l', laid.id]]), 1, null, [standing({ startMinutes: 600, endMinutes: 660 })])).toEqual([laid]);
    expect(rowsBeside(placed([['l', laid.id]]), 1, null, [standing({ teacherId: 'bo' })])).toEqual([laid]);
    expect(rowsBeside(placed([]), 1, null, [standing()])).toEqual([laid]);
    expect(rowsBeside(placed([['l', laid.id]]), 2, null, [standing()])).toEqual([]);
  });

  it('keeps a row whose lesson has been given another room or other weeks, and asks no room of a row that names none', () => {
    const roomed = { ...laid, roomId: 'sal1' };
    const beside = (lesson: Record<string, unknown>) => rowsBeside({ placements: [roomed], countedByRow: new Map([['l', roomed.id]]) }, 1, null, [standing(lesson)]);
    expect(beside({ roomId: 'sal1' })).toEqual([]);
    expect(beside({ roomId: 'sal2' })).toEqual([roomed]);
    expect(beside({ roomId: 'sal1', recurrence: 'ODD_WEEKS' })).toEqual([roomed]);
    expect(rowsBeside(placed([['l', laid.id]]), 1, null, [standing({ roomId: 'sal2' })])).toEqual([]);
  });

  // THE TWO WEEKS. `gone` was moved on the timplan after it was written: its row stands where it says in the week Generera lays, its lesson where it was in the week on the board.
  it('holds a lesson written from a förläggning against the rows nothing is written from, and any other lesson against every row', () => {
    const rows = [laid, { ...laid, id: 'row:written' }, { ...laid, id: 'row:unwritten' }];
    const counted = new Map([['mine', laid.id], ['gone', 'row:written']]);
    const beside = (candidate: string | null) => rowsBeside({ placements: rows, countedByRow: counted }, 1, candidate, [standing({ id: 'gone', startMinutes: 600, endMinutes: 660 })]).map((entry) => entry.id);
    expect(beside('mine')).toEqual(['row:unwritten']);
    expect(beside('loose')).toEqual([laid.id, 'row:written', 'row:unwritten']);
    expect(beside(null)).toEqual([laid.id, 'row:written', 'row:unwritten']);
  });

  it('says what the two share and where the link goes, flat, with long names cut and no block as an empty string', () => {
    expect(rowParams(laid, 'TEACHER', false, 'year')).toEqual({ resource: 'TEACHER', className: '7A', subjectName: 'Matematik', day: 1, start: '08:00', end: '09:00', postId: 'post', blockId: '', academicYearId: 'year' });
    const long = rowParams({ ...laid, subjectName: 'x'.repeat(200), blockId: 'block' }, 'GROUP', true, 'year');
    expect([String(long['subjectName']).length, long['blockId'], long['near']]).toEqual([120, 'block', 1]);
  });

  it('gives a judge of a week held in memory nothing where the week has no förläggning', async () => {
    expect(placedOfData({ placementLocks: [] })).toEqual({});
    await expect(placedOfData({ placementLocks: [laid] }).placed!()).resolves.toEqual({ placements: [laid], countedByRow: new Map() });
  });
});
