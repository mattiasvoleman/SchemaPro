import { besideInYear, besidePostView, lessonsBesidePost, mostLessonsInAWeek, sharedWeeksOf, type WeeklyLesson } from './lessons-beside-post';
import { coveringGroups, lessonKindOf } from './locked-coverage';

const day = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const time = (value: string): Date => new Date(`1970-01-01T${value}:00.000Z`);
// Monday 2026-08-17 (week 34) to Friday 2027-06-11 (week 23).
const year = { startDate: day('2026-08-17'), endDate: day('2027-06-11') };

type Lesson = WeeklyLesson & { id: string; startTime: Date; endTime: Date };
const lesson = (id: string, over: Partial<Lesson> = {}): Lesson => ({
  id,
  dayOfWeek: 2,
  startTime: time('10:00'),
  endTime: time('11:00'),
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  ...over,
});
const post = (over: Partial<Lesson> = {}) => ({ recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null, ...over });

const besideOf = (lessons: Lesson[], of = post()) =>
  lessonsBesidePost(
    lessons,
    coveringGroups(lessons, of, () => lessonKindOf(60, 't1')),
    of,
  );
const ids = (lessons: Lesson[], of = post()) => besideOf(lessons, of).map((one) => one.lesson.id);

describe('the lessons that run other weeks than their post', () => {
  it('counts nothing against the post for a lesson that runs a part of its weeks, and names it', () => {
    expect(ids([lesson('whole')])).toEqual([]);
    expect(ids([lesson('odd', { recurrence: 'ODD_WEEKS' })])).toEqual(['odd']);
    expect(ids([lesson('autumn', { endDate: day('2026-12-18') })])).toEqual(['autumn']);
    expect(ids([lesson('late', { startDate: day('2027-01-11') })])).toEqual(['late']);
  });

  it('leaves halves that follow on from each other: they answer the post between them', () => {
    const halves = [lesson('a', { endDate: day('2027-01-10') }), lesson('b', { startDate: day('2027-01-11') })];
    expect(ids(halves)).toEqual([]);
    // A week between them, and neither answers it.
    expect(ids([halves[0]!, lesson('b', { startDate: day('2027-01-18') })])).toEqual(['a', 'b']);
  });

  it('names both of an odd and an even lesson at their own times: no rule reads the two as one', () => {
    expect(ids([lesson('odd', { recurrence: 'ODD_WEEKS' }), lesson('even', { recurrence: 'EVEN_WEEKS', dayOfWeek: 4 })])).toEqual(['odd', 'even']);
  });

  it('names a lesson of every week on a post of the odd ones, with the weeks the two share', () => {
    const of = post({ recurrence: 'ODD_WEEKS' } as never);
    expect(besideOf([lesson('all')], of)).toMatchObject([{ lesson: { id: 'all' }, weeks: { recurrence: 'ODD_WEEKS', from: null, to: null } }]);
  });

  it('leaves a lesson that never runs while the post does', () => {
    const spring = post({ startDate: day('2027-01-11') });
    expect(ids([lesson('autumn', { endDate: day('2026-12-18') })], spring)).toEqual([]);
    expect(ids([lesson('even', { recurrence: 'EVEN_WEEKS' })], post({ recurrence: 'ODD_WEEKS' } as never))).toEqual([]);
    // The two share Monday and Tuesday of one week, and the lesson is a Thursday one.
    expect(ids([lesson('ends', { dayOfWeek: 4, endDate: day('2027-01-12') })], spring)).toEqual([]);
    expect(ids([lesson('ends', { dayOfWeek: 2, endDate: day('2027-01-12') })], spring)).toEqual(['ends']);
  });

  it('gives the shared weeks as the narrower of the two', () => {
    const shared = sharedWeeksOf(lesson('a', { startDate: day('2026-10-05'), endDate: day('2027-03-12') }), post({ startDate: day('2027-01-11') }));
    expect(shared).toEqual({ recurrence: 'ALL_WEEKS', from: day('2027-01-11'), to: day('2027-03-12') });
    // The post's end where it comes first, and the lesson's own where the post has none.
    expect(sharedWeeksOf(lesson('b', { endDate: day('2027-03-12') }), post({ endDate: day('2026-12-18') }))!.to).toEqual(day('2026-12-18'));
    expect(sharedWeeksOf(lesson('c'), post({ endDate: day('2026-12-18') }))!.to).toEqual(day('2026-12-18'));
  });

  it('leaves out, asked of the läsår, a lesson with no week of its own in it', () => {
    const inYear = (one: Lesson) => besideInYear(besideOf([one]), year).map(({ lesson: { id } }) => id);
    expect(inYear(lesson('odd', { recurrence: 'ODD_WEEKS' }))).toEqual(['odd']);
    expect(inYear(lesson('next', { startDate: day('2027-09-01') }))).toEqual([]);
    expect(inYear(lesson('before', { endDate: day('2026-08-14') }))).toEqual([]);
    // Week 23 is the last of the year: the odd lesson still has it, the even one has none.
    expect(inYear(lesson('last', { recurrence: 'ODD_WEEKS', startDate: day('2027-06-07') }))).toEqual(['last']);
    expect(inYear(lesson('none', { recurrence: 'EVEN_WEEKS', startDate: day('2027-06-07') }))).toEqual([]);
    // The year ends on a Friday, and Saturday comes after it.
    expect(inYear(lesson('saturday', { dayOfWeek: 6, startDate: day('2027-06-07') }))).toEqual([]);
  });
});

describe('the most lessons of the post one week holds', () => {
  const whole = lesson('whole', { dayOfWeek: 1 });

  it('is two where a part lesson stands beside a whole one', () => {
    const part = lesson('part', { endDate: day('2026-12-18') });
    expect(mostLessonsInAWeek(part, [whole, part], post(), year)).toBe(2);
  });

  it('is one where the parts never meet: two halves with a gap are not too many, they are only not counted', () => {
    const autumn = lesson('autumn', { endDate: day('2026-12-18') });
    const spring = lesson('spring', { startDate: day('2027-01-11') });
    expect(mostLessonsInAWeek(autumn, [autumn, spring], post(), year)).toBe(1);
    const odd = lesson('odd', { recurrence: 'ODD_WEEKS' });
    const even = lesson('even', { recurrence: 'EVEN_WEEKS', dayOfWeek: 4 });
    expect(mostLessonsInAWeek(odd, [odd, even], post(), year)).toBe(1);
  });

  it('counts only the weeks the post runs, and 0 for a lesson that runs in none of the läsår', () => {
    const all = lesson('all', { dayOfWeek: 1 });
    const other = lesson('other', { dayOfWeek: 3 });
    const part = lesson('part', { endDate: day('2026-09-30') });
    // All three stand in September; the post is the spring's.
    expect(mostLessonsInAWeek(all, [all, other, part], post({ startDate: day('2027-01-11') }), year)).toBe(2);
    expect(mostLessonsInAWeek(lesson('gone', { startDate: day('2028-01-10') }), [all], post(), year)).toBe(0);
  });

  it('reads the first and the last week of the läsår by their days', () => {
    // The year ends on a Friday: a Saturday lesson of the last week is not a lesson of the year.
    const friday = lesson('fri', { dayOfWeek: 5, startDate: day('2027-06-07') });
    const saturday = lesson('sat', { dayOfWeek: 6, startDate: day('2027-06-07') });
    expect(mostLessonsInAWeek(friday, [friday, saturday], post(), year)).toBe(1);
    // A year that ends on a Monday has that Monday.
    const monday = lesson('mon', { dayOfWeek: 1, startDate: day('2027-06-07') });
    expect(mostLessonsInAWeek(monday, [monday, lesson('all', { dayOfWeek: 1 })], post(), { ...year, endDate: day('2027-06-07') })).toBe(2);
    expect(mostLessonsInAWeek(lesson('first', { dayOfWeek: 1, endDate: day('2026-08-17') }), [lesson('first', { dayOfWeek: 1, endDate: day('2026-08-17') })], post(), year)).toBe(1);
  });
});

describe('the post as the check before a run is told it', () => {
  it('sends names, clock times and the shared weeks, in the order of the week, with no id', () => {
    const view = besidePostView('7A', 'Matematik', [
      { lesson: lesson('b', { dayOfWeek: 4 }), weeks: { recurrence: 'ODD_WEEKS', from: null, to: null } },
      { lesson: lesson('a', { startTime: time('08:15'), endTime: time('09:00') }), weeks: { recurrence: 'ALL_WEEKS', from: day('2027-01-11'), to: day('2027-03-12') } },
    ]);
    expect(view).toEqual({
      groupName: '7A',
      subjectName: 'Matematik',
      lessons: [
        { dayOfWeek: 2, startTime: '08:15', endTime: '09:00', recurrence: 'ALL_WEEKS', from: '2027-01-11', to: '2027-03-12' },
        { dayOfWeek: 4, startTime: '10:00', endTime: '11:00', recurrence: 'ODD_WEEKS', from: null, to: null },
      ],
    });
  });
});
