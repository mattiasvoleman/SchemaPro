import type { LessonRecurrence } from '@prisma/client';
import { lessonMinutesOf } from '../common/lesson-lengths';
import { lessonTeachersOf } from '../common/lesson-shares';
import { coverLockedLessons, coverLockedSharedLessons } from '../optimization/locked-coverage';
import { withoutPlaced, withoutPlacedShared } from '../optimization/placed-lessons';
import {
  boardPostOf as boardPostWithKey,
  boardPostShape,
  coveringLocksOf,
  sharedIntoLocksOf,
  keptViewOf,
  lessonsLeftOf,
  mealViewOf,
  type BoardPost,
  type KeptForCount,
} from './placement-board';
import { placedLessonsOf, placedTaughtOf, type PlacementShape } from './placement-fit';
import { rowsKeyOf } from './placement-rows-key';

/** The key the post's rows have, which the board only passes along: the count is what these tests are about. */
const ROWS_KEY = rowsKeyOf([]);
const boardPostOf = (post: BoardPost, locks: Parameters<typeof boardPostWithKey>[1], rows: readonly PlacementShape[]) =>
  boardPostWithKey(post, locks, rows, ROWS_KEY);

const ANNA = 'anna';
const BO = 'bo';
const GROUP = 'g-7a';
const SUBJECT = 'sub-ma';

const post = (over: Partial<BoardPost> = {}): BoardPost => ({
  id: 'post-1',
  studentGroupId: GROUP,
  subjectId: SUBJECT,
  teacherId: ANNA,
  coTeacherId: null,
  lessonsPerWeek: 3,
  minutesPerLesson: 60,
  lessonLengths: [],
  recurrence: 'ALL_WEEKS',
  blockId: null,
  startDate: null,
  endDate: null,
  shares: [],
  ...over,
});

const row = (minutes: number, recurrence: LessonRecurrence = 'ALL_WEEKS', teacherId: string | null = null): PlacementShape => ({
  minutes,
  recurrence,
  teacherId,
});

const kept = (over: Partial<KeptForCount> = {}): KeptForCount => ({
  studentGroupId: GROUP,
  subjectId: SUBJECT,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  teacherId: ANNA,
  minutes: 60,
  ...over,
});

const date = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

describe('boardPostOf: what a post has left', () => {
  it('has every lesson left when nothing answers one', () => {
    expect(boardPostOf(post(), [], [])).toEqual({
      id: 'post-1',
      studentGroupId: GROUP,
      subjectId: SUBJECT,
      teacherId: ANNA,
      coTeacherId: null,
      recurrence: 'ALL_WEEKS',
      startDate: null,
      endDate: null,
      minutesBefore: 0,
      minutesAfter: 0,
      cannotPlace: null,
      parts: [{ teacherId: ANNA, minutes: 60, count: 3, locked: 0, placed: 0, left: 3, cannotPlace: null }],
      rowsKey: ROWS_KEY,
    });
  });

  it('says the pupils\' minutes before and after the post\'s lessons, which the clash rule holds the class\'s other lessons out of (review of #326, MEDEL-3)', () => {
    expect(boardPostOf(post({ minutesBefore: 10, minutesAfter: 15 }), [], [])).toMatchObject({ minutesBefore: 10, minutesAfter: 15 });
    // A post whose shape names none has none: the lessons of a block member and the old callers read as before.
    expect(boardPostOf(post(), [], [])).toMatchObject({ minutesBefore: 0, minutesAfter: 0 });
  });

  it('says who the medlärare is, for the page\'s mirror of the clash rule', () => {
    expect(boardPostOf(post({ coTeacherId: BO }), [], []).coTeacherId).toBe(BO);
  });

  it('passes the key of the post\'s rows along as it was given, and counts nothing from it', () => {
    const key = rowsKeyOf([
      { id: 'p-1', requirementId: 'post-1', dayOfWeek: 2, startTime: new Date('1970-01-01T10:00:00.000Z'), minutes: 60, roomId: null, recurrence: 'ALL_WEEKS', teacherId: null },
    ]);
    expect(boardPostWithKey(post(), [], [], key).rowsKey).toBe(key);
    expect(boardPostWithKey(post(), [], [], key).parts).toEqual(boardPostWithKey(post(), [], [], ROWS_KEY).parts);
  });

  it('counts a lock first, then each förläggning, and leaves the rest to Generera', () => {
    const view = boardPostOf(post(), [{ minutes: 60, teacherId: ANNA }], [row(60), row(60)]);
    expect(view.parts).toEqual([{ teacherId: ANNA, minutes: 60, count: 3, locked: 1, placed: 2, left: 0, cannotPlace: null }]);
  });

  it('counts an odd and an even row of one length as one lesson in two places', () => {
    const view = boardPostOf(post(), [], [row(60, 'ODD_WEEKS'), row(60, 'EVEN_WEEKS')]);
    expect(view.parts[0]).toMatchObject({ count: 3, placed: 1, left: 2 });
    // A lone half places nothing: the row is in the list with its refusal, the post still has all three.
    expect(boardPostOf(post(), [], [row(60, 'ODD_WEEKS')]).parts[0]).toMatchObject({ placed: 0, left: 3 });
  });

  it('takes a förläggning off the length it places, not the nearest', () => {
    const split = post({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });
    const view = boardPostOf(split, [], [row(40)]);
    expect(view.parts).toEqual([
      { teacherId: ANNA, minutes: 80, count: 1, locked: 0, placed: 0, left: 1, cannotPlace: null },
      { teacherId: ANNA, minutes: 40, count: 1, locked: 0, placed: 1, left: 0, cannotPlace: null },
    ]);
  });

  it('lets a lock cancel the nearest length, as Generera does (70 on 80 + 40 is the 80)', () => {
    const split = post({ lessonsPerWeek: 2, minutesPerLesson: 80, lessonLengths: [80, 40] });
    const view = boardPostOf(split, [{ minutes: 70, teacherId: 'x' }], []);
    expect(view.parts.map((part) => [part.minutes, part.locked, part.left])).toEqual([
      [80, 1, 0],
      [40, 0, 1],
    ]);
  });

  it('adds a förläggning no lesson is left for to nothing: the row has its refusal, the post its lessons', () => {
    const view = boardPostOf(post({ lessonsPerWeek: 1 }), [{ minutes: 60, teacherId: ANNA }], [row(60)]);
    expect(view.parts[0]).toMatchObject({ count: 1, locked: 1, placed: 0, left: 0 });
  });

  it('counts a shared post per teacher: Bo\'s lock answers Bo\'s lesson, and Bo\'s förläggning none of Anna\'s', () => {
    const shared = post({ shares: [{ teacherId: BO, lessons: 1, minutes: 60 }] });
    const view = boardPostOf(shared, [{ minutes: 60, teacherId: BO }], [row(60, 'ALL_WEEKS', BO), row(60, 'ALL_WEEKS', ANNA)]);
    expect(view.parts).toEqual([
      { teacherId: ANNA, minutes: 60, count: 2, locked: 0, placed: 1, left: 1, cannotPlace: null },
      { teacherId: BO, minutes: 60, count: 1, locked: 1, placed: 0, left: 0, cannotPlace: null },
    ]);
  });

  it('says a part nobody teaches cannot be placed, on a shared post only', () => {
    const shared = post({ shares: [{ teacherId: null, lessons: 1, minutes: 60 }] });
    expect(boardPostOf(shared, [], []).parts).toEqual([
      { teacherId: ANNA, minutes: 60, count: 2, locked: 0, placed: 0, left: 2, cannotPlace: null },
      { teacherId: null, minutes: 60, count: 1, locked: 0, placed: 0, left: 1, cannotPlace: 'NO_TEACHER' },
    ]);
    // A post that shares nothing and has no huvudlärare is placed as it always was.
    expect(boardPostOf(post({ teacherId: null }), [], []).parts[0]!.cannotPlace).toBeNull();
  });

  it('says a post in a parallel block cannot be placed, and states its dates as days', () => {
    const view = boardPostOf(post({ blockId: 'block-1', startDate: date('2026-08-24'), endDate: date('2026-12-20') }), [], []);
    expect(view).toMatchObject({ cannotPlace: 'BLOCK', startDate: '2026-08-24', endDate: '2026-12-20' });
  });

  /*
   * THE SAME COUNT AS GENERERA, over many shapes: the helpers its fetch reads (coverLockedLessons, withoutPlaced and,
   * on a shared post, their per-teacher twins), called here in the order the fetch calls them, against what the week
   * of förläggningar says. A figure that moved from the one to the other would fail here.
   */
  it('equals Generera\'s count over a sweep of posts, locks and rows', () => {
    const lengths = [[60, 60, 60], [80, 40], [80, 60, 40], [45], [60, 60]];
    const lockSets = [[], [60], [80], [70], [60, 60], [40, 80], [100]];
    const rowSets: PlacementShape[][] = [
      [],
      [row(60)],
      [row(40), row(80)],
      [row(60, 'ODD_WEEKS'), row(60, 'EVEN_WEEKS')],
      [row(60, 'ODD_WEEKS')],
      [row(60), row(60), row(60), row(60)],
    ];
    let cases = 0;
    for (const set of lengths) {
      for (const lockMinutes of lockSets) {
        for (const rows of rowSets) {
          const unit = post({ lessonsPerWeek: set.length, minutesPerLesson: Math.max(...set), lessonLengths: new Set(set).size > 1 ? set : [] });
          const locks = lockMinutes.map((minutes) => ({ minutes, teacherId: ANNA }));
          const view = boardPostOf(unit, locks, rows);
          const afterLocks = coverLockedLessons(lessonMinutesOf(unit), lockMinutes);
          const left = withoutPlaced(afterLocks, placedLessonsOf(unit, rows));
          expect(view.parts.flatMap((part) => Array<number>(part.left).fill(part.minutes)).sort((a, b) => b - a)).toEqual(left);
          for (const part of view.parts) expect(part.locked + part.placed + part.left).toBe(part.count);
          cases += 1;
        }
      }
    }
    expect(cases).toBe(lengths.length * lockSets.length * rowSets.length);
  });

  it('equals Generera\'s count on a shared post, teacher by teacher', () => {
    const shared = post({ lessonsPerWeek: 4, shares: [{ teacherId: BO, lessons: 2, minutes: 60 }] });
    const lockSets = [[], [{ minutes: 60, teacherId: BO }], [{ minutes: 60, teacherId: 'cecilia' }], [{ minutes: 40, teacherId: ANNA }]];
    const rowSets: PlacementShape[][] = [[], [row(60, 'ALL_WEEKS', BO)], [row(60, 'ALL_WEEKS', ANNA), row(60, 'ALL_WEEKS', BO), row(60, 'ALL_WEEKS', BO), row(60, 'ALL_WEEKS', BO)]];
    for (const locks of lockSets) {
      for (const rows of rowSets) {
        const view = boardPostOf(shared, locks, rows);
        const afterLocks = coverLockedSharedLessons(lessonTeachersOf(shared), locks);
        const left = rows.length > 0 ? withoutPlacedShared(afterLocks, placedTaughtOf(shared, rows)) : afterLocks;
        const fromView = view.parts.flatMap((part) => Array.from({ length: part.left }, () => `${part.teacherId}|${part.minutes}`));
        expect(fromView.sort()).toEqual(left.map((lesson) => `${lesson.teacherId}|${lesson.minutes}`).sort());
        for (const part of view.parts) expect(part.locked + part.placed + part.left).toBe(part.count);
      }
    }
  });
});

describe('lessonsLeftOf: does Generera have anything to place at all (review of #339, LÅG-1)', () => {
  const view = (over: Partial<BoardPost>, locks: Parameters<typeof boardPostOf>[1], rows: readonly PlacementShape[]) =>
    boardPostOf(post({ lessonsPerWeek: 2, ...over }), locks, rows);

  it('is true while any post has a lesson left, and false when a lock or a förläggning answers every lesson of every post', () => {
    const answered = view({}, [{ minutes: 60, teacherId: ANNA }], [row(60)]);
    expect(lessonsLeftOf([answered])).toBe(false);
    expect(lessonsLeftOf([answered, view({ id: 'post-2' }, [], [row(60)])])).toBe(true);
    expect(lessonsLeftOf([])).toBe(false);
  });

  it('counts a lesson no one can teach as left: the engine is asked for it', () => {
    const shared = view({ shares: [{ teacherId: null, lessons: 1, minutes: 60 }, { teacherId: ANNA, lessons: 1, minutes: 60 }] }, [], [row(60, 'ALL_WEEKS', ANNA)]);
    expect(lessonsLeftOf([shared])).toBe(true);
  });
});

describe('coveringLocksOf', () => {
  const unit = boardPostShape({ ...post(), lessonLengths: [] });

  it('takes the kept lessons of the post\'s class and subject that run the post\'s weeks, each its length and teacher', () => {
    const locks = coveringLocksOf(unit, [
      kept({ minutes: 60 }),
      kept({ minutes: 45, teacherId: BO }),
      kept({ studentGroupId: 'g-7b' }),
      kept({ subjectId: 'sub-sv' }),
    ]);
    expect(locks).toEqual([
      { minutes: 60, teacherId: ANNA },
      { minutes: 45, teacherId: BO },
    ]);
  });

  it('leaves out a lesson of other weeks, and one that stops before the post does (lockCoversDemand)', () => {
    const dated = boardPostShape({ ...post(), lessonLengths: [], startDate: date('2026-08-24'), endDate: date('2026-12-20') });
    expect(coveringLocksOf(unit, [kept({ recurrence: 'ODD_WEEKS' })])).toEqual([]);
    expect(coveringLocksOf(dated, [kept({ endDate: date('2026-10-04') })])).toEqual([]);
    // A lesson that runs the whole year covers a post that runs a term.
    expect(coveringLocksOf(dated, [kept()])).toHaveLength(1);
  });

  // E6-2: a lesson cut from a week is two lessons that are one. Between them they run every week the post does, and the post must read them as the one lock it was.
  describe('the halves of a lesson cut from a week (E6-2, g566)', () => {
    const before = (over: Partial<KeptForCount> = {}) => kept({ endDate: date('2026-10-04'), ...over });
    const after = (over: Partial<KeptForCount> = {}) => kept({ startDate: date('2026-10-05'), ...over });

    it('counts two halves that follow on from each other and together run the post\'s weeks as ONE lock, and not as none', () => {
      expect(coveringLocksOf(unit, [before(), after()])).toEqual([{ minutes: 60, teacherId: ANNA }]);
      // the post reads it as it read the whole lesson: one of its three is laid
      const view = boardPostOf(unit as unknown as BoardPost, coveringLocksOf(unit, [before(), after()]), []);
      expect(view.parts.map((part) => [part.locked, part.left])).toEqual([[1, 2]]);
    });

    it('counts a cut in three the same, and two separate cut lessons as two', () => {
      const middle = kept({ startDate: date('2026-10-05'), endDate: date('2026-12-20') });
      const last = kept({ startDate: date('2026-12-21') });
      expect(coveringLocksOf(unit, [before(), middle, last])).toHaveLength(1);
      expect(coveringLocksOf(unit, [before(), after(), before(), after()])).toHaveLength(2);
    });

    it('does not count halves with a week between them or of other parities, nor halves that stop short of the post; a half of another length is one lesson with the first', () => {
      expect(coveringLocksOf(unit, [before(), after({ startDate: date('2026-10-12') })])).toEqual([]);
      expect(coveringLocksOf(unit, [before(), after({ minutes: 45 })])).toEqual(coveringLocksOf(unit, [before(), after()]));
      expect(coveringLocksOf(unit, [before(), after({ minutes: 45 })])).toHaveLength(1);
      expect(coveringLocksOf(unit, [before({ recurrence: 'ODD_WEEKS' }), after()])).toEqual([]);
      expect(coveringLocksOf(unit, [before(), after({ endDate: date('2027-01-15') })])).toEqual([]);
    });

    it('does not take a half of another parity for the rest of the lesson (g566b)', () => {
      expect(coveringLocksOf(unit, [before(), after({ recurrence: 'ODD_WEEKS' })])).toEqual([]);
    });

    it('answers the same whatever order the lessons are read in, whether the halves that could be counted differ in length or in teacher (g566b: the tray, the week of förläggningar and Generera read them in different orders)', () => {
      const permutations = (count: number): number[][] => {
        const out: number[][] = [];
        const permute = (rest: number[], taken: number[] = []) => (rest.length === 0 ? out.push(taken) : rest.forEach((at) => permute(rest.filter((other) => other !== at), [...taken, at])));
        permute(Array.from({ length: count }, (_unused, at) => at));
        return out;
      };
      // Two lessons cut at the same week that differ in length only, and one half after the cut of a third kind: one of the two is counted, the same one in every order.
      const byLength = [before({ minutes: 60 }), before({ minutes: 45 }), after({ minutes: 90 })];
      expect(new Set(permutations(3).map((order) => JSON.stringify(coveringLocksOf(unit, order.map((at) => byLength[at]!))))).size).toBe(1);
      // The same for two that differ in teacher only.
      const byTeacher = [before({ minutes: 60 }), before({ minutes: 60, teacherId: BO }), after({ minutes: 90 })];
      expect(new Set(permutations(3).map((order) => JSON.stringify(coveringLocksOf(unit, order.map((at) => byTeacher[at]!))))).size).toBe(1);
    });

    it('does not count the same lock twice: a whole lesson beside two halves of another is two locks', () => {
      expect(coveringLocksOf(unit, [kept(), before(), after()])).toHaveLength(2);
    });
  });
});

describe('the views', () => {
  it('states a kept lesson with ids and clock times, and no pupil', () => {
    const view = keptViewOf({
      id: 'l-1',
      dayOfWeek: 3,
      startTime: new Date('1970-01-01T09:05:00.000Z'),
      endTime: new Date('1970-01-01T10:05:00.000Z'),
      studentGroupId: GROUP,
      extraGroups: [{ studentGroupId: 'g-7b' }],
      subjectId: SUBJECT,
      teacherId: ANNA,
      coTeacherId: null,
      roomId: null,
      recurrence: 'ODD_WEEKS',
      startDate: date('2026-08-24'),
      endDate: null,
      isLocked: true,
      isGenerated: false,
    });
    expect(view).toEqual({
      id: 'l-1',
      dayOfWeek: 3,
      startTime: '09:05',
      endTime: '10:05',
      studentGroupId: GROUP,
      extraGroupIds: ['g-7b'],
      subjectId: SUBJECT,
      teacherId: ANNA,
      coTeacherId: null,
      roomId: null,
      recurrence: 'ODD_WEEKS',
      startDate: '2026-08-24',
      endDate: null,
      locked: true,
      generated: false,
    });
    expect(JSON.stringify(view)).not.toMatch(/participants|studentId/);
  });

  it('states a hand-placed meal with its weeks', () => {
    expect(
      mealViewOf({
        id: 'm-1',
        studentGroupId: GROUP,
        dayOfWeek: 2,
        startTime: new Date('1970-01-01T11:00:00.000Z'),
        endTime: new Date('1970-01-01T11:30:00.000Z'),
        startDate: null,
        endDate: date('2026-12-20'),
      }),
    ).toEqual({ id: 'm-1', studentGroupId: GROUP, dayOfWeek: 2, startTime: '11:00', endTime: '11:30', startDate: null, endDate: '2026-12-20' });
  });
});

describe('sharedIntoLocksOf (samläsning)', () => {
  const unit = boardPostShape({ ...post(), lessonLengths: [] });
  const at = (day: number, start: string, over: Partial<KeptForCount> = {}) => ({
    ...kept(over),
    dayOfWeek: day,
    startTime: new Date(`1970-01-01T${start}:00.000Z`),
    endTime: new Date(`1970-01-01T${start}:00.000Z`),
  });
  const shared = (day: number, start: string, over: Partial<KeptForCount> = {}) => at(day, start, { studentGroupId: 'g-7b', extraGroups: [{ studentGroupId: GROUP }], ...over });

  it('is nothing for a post whose lessons are its class’s own', () => {
    expect(sharedIntoLocksOf(unit, [at(1, '08:00'), at(2, '09:00', { studentGroupId: 'g-7b' })])).toBeUndefined();
  });

  it('names the first of the other class’s lessons by day and start, counts the rest, and gives the locks without them', () => {
    const answer = sharedIntoLocksOf(unit, [at(1, '08:00', { minutes: 45 }), shared(3, '08:00'), shared(2, '13:00', { minutes: 40 })]);
    expect(answer?.cause).toEqual({ studentGroupId: 'g-7b', dayOfWeek: 2, startTime: new Date('1970-01-01T13:00:00.000Z'), endTime: new Date('1970-01-01T13:00:00.000Z'), more: 1 });
    expect(answer?.without).toEqual([{ minutes: 45, teacherId: ANNA }]);
  });

  it('leaves out a shared lesson that does not run the post’s weeks, and counts the two halves of one as one', () => {
    expect(sharedIntoLocksOf(unit, [shared(1, '08:00', { recurrence: 'ODD_WEEKS' })])).toBeUndefined();
    const halves = [shared(1, '08:00', { endDate: date('2026-11-01') }), shared(1, '08:00', { startDate: date('2026-11-02') })];
    expect(sharedIntoLocksOf(unit, halves)?.cause.more).toBe(0);
  });
});
