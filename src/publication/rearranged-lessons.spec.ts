import { rearrangedLessons, scopeOfLaid, type LaidLesson } from './rearranged-lessons';

const clock = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const lesson = (id: string, over: Partial<LaidLesson> = {}): LaidLesson => ({
  id,
  subjectId: 'ma',
  studentGroupId: '7a',
  extraGroupIds: [],
  studentIds: [],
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
    ['other weeks', { recurrence: 'ODD_WEEKS' as const }],
    ['a part of the year', { startDate: new Date('2096-10-01T00:00:00.000Z') }],
    ['an end', { endDate: new Date('2096-12-01T00:00:00.000Z') }],
  ])('says both the old and the new of a lesson made again with %s', (_what, change) => {
    expect(ids(rearrangedLessons([lesson('old')], [lesson('new', change)]))).toEqual({ gone: ['old'], fresh: ['new'] });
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

  it('counts a parked lesson as standing nowhere: neither gone nor fresh', () => {
    expect(ids(rearrangedLessons([lesson('old', { isParked: true })], [lesson('new')]))).toEqual({ gone: [], fresh: [] });
    expect(ids(rearrangedLessons([lesson('old')], [lesson('new', { isParked: true, dayOfWeek: 1 })]))).toEqual({ gone: ['old'], fresh: [] });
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
});
