import { rearrangedLessons, scopeOfLaid, type LaidLesson } from './rearranged-lessons';

const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const lesson = (id: string, over: Partial<LaidLesson> = {}): LaidLesson => ({
  id,
  subjectId: 'ma',
  studentGroupId: '7a',
  extraGroupIds: [],
  studentIds: [],
  teacherId: 'ek',
  roomId: 'r1',
  dayOfWeek: 3,
  startTime: clock('10:00'),
  endTime: clock('11:00'),
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  isParked: false,
  ...over,
});
const ids = (result: ReturnType<typeof rearrangedLessons>) => ({ gone: result.gone.map((item) => item.id), fresh: result.fresh.map((item) => item.id) });

describe('rearrangedLessons: the lessons a publication made again or took away under other ids (g561 L-4)', () => {
  it('says nothing of a lesson made again under a new id with the same content, in whatever order its classes and pupils are listed', () => {
    const before = lesson('old', { extraGroupIds: ['b', 'a'], studentIds: ['p2', 'p1'] });
    const after = lesson('new', { extraGroupIds: ['a', 'b'], studentIds: ['p1', 'p2'] });
    expect(ids(rearrangedLessons([before], [after]))).toEqual({ gone: [], fresh: [] });
  });

  it.each([
    ['another time', { startTime: clock('13:00'), endTime: clock('14:00') }],
    ['another day', { dayOfWeek: 4 }],
    ['another subject', { subjectId: 'sv' }],
    ['another class', { studentGroupId: '7b' }],
    ['another extra class', { extraGroupIds: ['x'] }],
    ['another named pupil', { studentIds: ['p'] }],
    ['another teacher', { teacherId: 'sv' }],
    ['no teacher', { teacherId: null }],
    ['another room', { roomId: 'r2' }],
    ['no room', { roomId: null }],
    ['other weeks', { recurrence: 'ODD_WEEKS' as const }],
    ['a part of the year', { startDate: new Date('2096-10-01T00:00:00.000Z') }],
    ['an end', { endDate: new Date('2096-12-01T00:00:00.000Z') }],
  ])('says both the old and the new of a lesson made again with %s', (_what, change) => {
    expect(ids(rearrangedLessons([lesson('old')], [lesson('new', change)]))).toEqual({ gone: ['old'], fresh: ['new'] });
  });

  describe('halves cut at another date (g642 F2: a restore of a version cut in another week)', () => {
    const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
    const half = (id: string, from: string | null, to: string | null, over: Partial<LaidLesson> = {}) =>
      lesson(id, { startDate: from === null ? null : day(from), endDate: to === null ? null : day(to), ...over });

    it('says nothing when the halves of a lesson are cut at another date and the weeks the lesson is held on together are the same', () => {
      const published = [half('a', null, '2026-12-20'), half('c', '2026-12-21', null)];
      const draft = [half('a', null, '2026-10-04'), half('later', '2026-10-05', null)];
      expect(ids(rearrangedLessons(published, draft))).toEqual({ gone: [], fresh: [] });
    });

    it('says nothing for three halves made two, and two made three', () => {
      const three = [half('a', null, '2026-10-04'), half('b', '2026-10-05', '2026-12-20'), half('c', '2026-12-21', null)];
      const two = [half('a', null, '2026-11-01'), half('d', '2026-11-02', null)];
      expect(ids(rearrangedLessons(three, two))).toEqual({ gone: [], fresh: [] });
      expect(ids(rearrangedLessons(two, three))).toEqual({ gone: [], fresh: [] });
    });

    it('says the lesson when its weeks are not the same: a half that is gone and not replaced, a gap, or a day more', () => {
      const published = [half('a', null, '2026-12-20'), half('c', '2026-12-21', null)];
      expect(ids(rearrangedLessons(published, [half('a', null, '2026-12-20'), half('later', '2027-01-04', null)]))).toEqual({ gone: ['c'], fresh: ['later'] });
      expect(ids(rearrangedLessons(published, [half('a', null, '2026-10-04'), half('later', '2026-10-05', '2027-05-30')]))).toEqual({ gone: ['c'], fresh: ['later'] });
      expect(ids(rearrangedLessons(published, [half('a', null, '2026-12-20')]))).toEqual({ gone: ['c'], fresh: [] });
    });

    it('says the lesson when what it holds is not the same: another teacher or another room on the half that came', () => {
      const published = [half('a', null, '2026-12-20'), half('c', '2026-12-21', null)];
      expect(ids(rearrangedLessons(published, [half('a', null, '2026-10-04'), half('later', '2026-10-05', null, { teacherId: 'sv' })]))).toEqual({ gone: ['c'], fresh: ['later'] });
      expect(ids(rearrangedLessons(published, [half('a', null, '2026-10-04'), half('later', '2026-10-05', null, { roomId: 'r2' })]))).toEqual({ gone: ['c'], fresh: ['later'] });
    });

    it('keeps two lessons of one class apart, each by what it holds, and says the one whose weeks changed', () => {
      const monday = (id: string, from: string | null, to: string | null) => half(id, from, to, { dayOfWeek: 1 });
      const published = [half('a', null, '2026-12-20'), half('c', '2026-12-21', null), monday('m', null, null)];
      const draft = [half('a', null, '2026-10-04'), half('later', '2026-10-05', null), monday('m2', '2026-10-05', null)];
      expect(ids(rearrangedLessons(published, draft))).toEqual({ gone: ['m'], fresh: ['m2'] });
    });
  });

  it('reads each lesson a set number of times however many places changed: a week laid again, 400 lessons gone and 400 new', () => {
    let reads = 0;
    const counted = (id: string, minute: number): LaidLesson => {
      const made = lesson(id, { startTime: new Date(Date.UTC(1970, 0, 1, 0, minute)), endTime: new Date(Date.UTC(1970, 0, 1, 0, minute + 1)) });
      Object.defineProperty(made, 'subjectId', { enumerable: true, get: () => ((reads += 1), 'ma') });
      return made;
    };
    const published = Array.from({ length: 400 }, (_, n) => counted(`old-${n}`, n));
    const draft = Array.from({ length: 400 }, (_, n) => counted(`new-${n}`, 500 + n));

    const result = rearrangedLessons(published, draft);

    expect([result.gone.length, result.fresh.length]).toEqual([400, 400]);
    expect(reads).toBeLessThan(20 * 800);
  });

  it('says a lesson that only went', () => {
    expect(ids(rearrangedLessons([lesson('old'), lesson('kept', { dayOfWeek: 1 })], [lesson('kept', { dayOfWeek: 1 })]))).toEqual({ gone: ['old'], fresh: [] });
  });

  it('says nothing when no lesson vanished under its id, though the draft has new ones: a publication that only adds says what it did before', () => {
    expect(ids(rearrangedLessons([lesson('kept')], [lesson('kept'), lesson('added', { dayOfWeek: 1 })]))).toEqual({ gone: [], fresh: [] });
  });

  it('pairs one for one: of two the same that went and one that came, one went', () => {
    expect(ids(rearrangedLessons([lesson('a'), lesson('b')], [lesson('c')])).gone).toHaveLength(1);
    expect(ids(rearrangedLessons([lesson('a'), lesson('b')], [lesson('c')])).fresh).toEqual([]);
    expect(ids(rearrangedLessons([lesson('a')], [lesson('b'), lesson('c')])).fresh).toHaveLength(1);
  });

  describe('a lesson made again under another second teacher', () => {
    const retaught = (result: ReturnType<typeof rearrangedLessons>) => result.retaught.map((pair) => [pair.lesson.id, pair.had]);

    it('says nothing to the families, and names who stood on the old one', () => {
      const result = rearrangedLessons([lesson('old', { coTeacherId: 'bo' })], [lesson('new', { coTeacherId: 'cy' })]);
      expect(ids(result)).toEqual({ gone: [], fresh: [] });
      expect(retaught(result)).toEqual([['new', ['ek', 'bo']]]);
    });

    it('pairs two alike lessons by their second teacher first, so that a swap of ids is no change', () => {
      const published = [lesson('a', { coTeacherId: 'bo' }), lesson('b', { coTeacherId: 'cy' })];
      const draft = [lesson('c', { coTeacherId: 'cy' }), lesson('d', { coTeacherId: 'bo' })];
      expect(retaught(rearrangedLessons(published, draft))).toEqual([]);
    });

    it('finds the one that changed beside one that did not', () => {
      const published = [lesson('a', { coTeacherId: 'bo' }), lesson('b', { coTeacherId: 'cy' })];
      const draft = [lesson('c', { coTeacherId: 'di' }), lesson('d', { coTeacherId: 'bo' })];
      expect(retaught(rearrangedLessons(published, draft))).toEqual([['c', ['ek', 'cy']]]);
    });

    it('finds it on halves cut at another date, whose weeks together are the same', () => {
      const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
      const published = [lesson('a', { endDate: day('2096-12-20'), coTeacherId: 'bo' }), lesson('c', { startDate: day('2096-12-21'), coTeacherId: 'bo' })];
      const draft = [lesson('a', { endDate: day('2096-10-04'), coTeacherId: 'bo' }), lesson('later', { startDate: day('2096-10-05'), coTeacherId: 'cy' })];
      const result = rearrangedLessons(published, draft);
      expect(ids(result)).toEqual({ gone: [], fresh: [] });
      expect(retaught(result)).toEqual([['a', ['ek', 'bo', 'ek', 'bo']]]);
    });
  });

  it('counts a parked lesson as standing nowhere: neither gone nor fresh', () => {
    expect(ids(rearrangedLessons([lesson('old', { isParked: true })], [lesson('new')]))).toEqual({ gone: [], fresh: [] });
    expect(ids(rearrangedLessons([lesson('old')], [lesson('new', { isParked: true, dayOfWeek: 1 })]))).toEqual({ gone: ['old'], fresh: [] });
  });

  // A change of only the start or only the end is another lesson: the time that the pairing reads is both (g628: each key was taken out in turn, and these two were not missed).
  it.each([
    ['only the start', { startTime: clock('10:30') }],
    ['only the end', { endTime: clock('11:30') }],
  ])('says both the old and the new of a lesson made again with another time in %s', (_what, change) => {
    expect(ids(rearrangedLessons([lesson('old')], [lesson('new', change)]))).toEqual({ gone: ['old'], fresh: ['new'] });
  });

  it('says nothing of a parked lesson that was taken away, whether or not something else came', () => {
    expect(ids(rearrangedLessons([lesson('old', { isParked: true })], []))).toEqual({ gone: [], fresh: [] });
    expect(ids(rearrangedLessons([lesson('old', { isParked: true })], [lesson('new', { dayOfWeek: 1 })]))).toEqual({ gone: [], fresh: [] });
  });

  it('lists each side by the week: day, then start', () => {
    const result = rearrangedLessons(
      [lesson('late', { dayOfWeek: 5 }), lesson('early', { dayOfWeek: 1 })],
      [lesson('noon', { dayOfWeek: 2, startTime: clock('12:00'), endTime: clock('13:00') }), lesson('morning', { dayOfWeek: 2, startTime: clock('08:00'), endTime: clock('09:00') })],
    );
    expect(ids(result)).toEqual({ gone: ['early', 'late'], fresh: ['morning', 'noon'] });
  });

  it('reaches the class, the joined classes and the named pupils', () => {
    expect(scopeOfLaid(lesson('a', { extraGroupIds: ['x'], studentIds: ['p'] }))).toEqual({ subjectId: 'ma', groupIds: ['7a', 'x'], participantIds: ['p'] });
  });

  it('says nothing of a lesson that had ended before the days the publication covers, or begins after them: its going or coming changes nobody\'s week by it (g628)', () => {
    const days = { from: '2096-10-01', to: '2096-12-20' };
    const ended = lesson('ended', { endDate: new Date('2096-09-30T00:00:00.000Z') });
    const later = lesson('later', { dayOfWeek: 4, startDate: new Date('2096-12-21T00:00:00.000Z') });
    expect(ids(rearrangedLessons([ended, lesson('kept', { dayOfWeek: 1 })], [lesson('kept', { dayOfWeek: 1 })], days))).toEqual({ gone: [], fresh: [] });
    expect(ids(rearrangedLessons([lesson('old')], [lesson('new', { dayOfWeek: 5 }), later], days))).toEqual({ gone: ['old'], fresh: ['new'] });
    // Without the days there is nothing to leave out, as before.
    expect(ids(rearrangedLessons([ended, lesson('kept', { dayOfWeek: 1 })], [lesson('kept', { dayOfWeek: 1 })]))).toEqual({ gone: ['ended'], fresh: [] });
  });

  it('counts the first and the last day the publication covers as inside it', () => {
    const days = { from: '2096-10-01', to: '2096-12-20' };
    const endsOnTheFirst = lesson('a', { endDate: new Date('2096-10-01T00:00:00.000Z') });
    const beginsOnTheLast = lesson('b', { dayOfWeek: 2, startDate: new Date('2096-12-20T00:00:00.000Z') });
    expect(ids(rearrangedLessons([endsOnTheFirst, lesson('kept', { dayOfWeek: 1 })], [lesson('kept', { dayOfWeek: 1 }), lesson('c', { dayOfWeek: 5 }), beginsOnTheLast], days))).toEqual({ gone: ['a'], fresh: ['b', 'c'] });
  });
});

describe('rearrangedLessons: the weeks of a place (g655, what the mutants of the coverage left alive)', () => {
  const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
  const half = (id: string, from: string | null, to: string | null, over: Partial<LaidLesson> = {}) =>
    lesson(id, { startDate: from === null ? null : day(from), endDate: to === null ? null : day(to), ...over });

  it('counts a lesson that lies inside another of the same place for the weeks of the one that is longer', () => {
    // Two lessons of one place before, one inside the other (a draft that has them as one): the weeks held are the longer one's.
    const published = [half('long', '2026-08-17', '2027-06-11'), half('inside', '2026-10-05', '2026-11-01')];
    expect(ids(rearrangedLessons(published, [half('later', '2026-08-17', '2027-06-11')]))).toEqual({ gone: [], fresh: [] });
  });

  it('does not count a parked lesson for the weeks of a place, before or after', () => {
    const published = [half('a', '2026-09-01', '2026-12-20'), half('c', '2026-12-21', '2027-06-01'), half('p', '2026-08-01', '2026-08-31', { isParked: true })];
    expect(ids(rearrangedLessons(published, [half('a', '2026-09-01', '2026-10-04'), half('later', '2026-10-05', '2027-06-01')]))).toEqual({ gone: [], fresh: [] });
    const draft = [half('a', '2026-09-01', '2026-10-04'), half('later', '2026-10-05', '2027-06-01'), half('q', '2027-06-02', '2027-06-30', { isParked: true })];
    expect(ids(rearrangedLessons([half('a', '2026-09-01', '2026-12-20'), half('c', '2026-12-21', '2027-06-01')], draft))).toEqual({ gone: [], fresh: [] });
  });

  it('judges the place of a lesson that came as well as the places of those that went: a half that came while an unrelated lesson went, the weeks of its place the same', () => {
    // 'x' (another place) goes and is said; the later half of the place that stays whole in its weeks is not.
    const published = [half('a', null, null), lesson('x', { dayOfWeek: 1 })];
    const draft = [half('a', null, '2026-10-04'), half('b', '2026-10-05', null)];
    expect(ids(rearrangedLessons(published, draft))).toEqual({ gone: ['x'], fresh: [] });
  });
});
