import type { TeacherDayRule, TeachingLesson } from './teacher-day';
import { distributionWorsened, teacherDayWorsened } from './week-rules';

const MON = 1;
const TUE = 2;
const WED = 3;
const THU = 4;

let next = 0;
const lesson = (dayOfWeek: number, start = 480, over: Partial<TeachingLesson> = {}): TeachingLesson => ({
  id: `l${(next += 1)}`,
  dayOfWeek,
  startMinutes: start,
  endMinutes: start + 60,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  ...over,
});

const autumn = { startDate: '2026-08-17', endDate: '2026-12-18' };
const spring = { startDate: '2027-01-11', endDate: '2027-06-11' };
const YEAR = { startDate: '2026-08-17', endDate: '2027-06-11' };

describe('distributionWorsened', () => {
  const onceADay = { maxLessonsPerDay: 1, minDaysBetween: null };
  const notInARow = { maxLessonsPerDay: null, minDaysBetween: 2 };

  it('is null for a post without a rule, whatever the proposal does', () => {
    expect(distributionWorsened({ maxLessonsPerDay: null, minDaysBetween: null }, [], [lesson(MON), lesson(MON, 600)])).toBeNull();
  });

  it('finds a second lesson on a day that may hold one, and not a lesson on a free day', () => {
    const there = lesson(MON);
    expect(distributionWorsened(onceADay, [there], [there, lesson(MON, 600)])).toEqual({ kind: 'PER_DAY', dayOfWeek: MON, count: 2, max: 1 });
    expect(distributionWorsened(onceADay, [there], [there, lesson(TUE)])).toBeNull();
  });

  it('leaves a day that was over already alone, unless it grows', () => {
    const [a, b] = [lesson(MON), lesson(MON, 600)];
    expect(distributionWorsened(onceADay, [a, b], [a, b])).toBeNull();
    expect(distributionWorsened(onceADay, [a, b], [a, b, lesson(TUE)])).toBeNull();
    expect(distributionWorsened(onceADay, [a, b], [a, b, lesson(MON, 720)])).toEqual({ kind: 'PER_DAY', dayOfWeek: MON, count: 3, max: 1 });
  });

  it('finds the day a move makes too full, though the move empties another that was too full', () => {
    const [a, b, c] = [lesson(MON), lesson(MON, 600), lesson(TUE)];
    expect(distributionWorsened(onceADay, [a, b, c], [a, { ...b, dayOfWeek: TUE }, c])).toEqual({ kind: 'PER_DAY', dayOfWeek: TUE, count: 2, max: 1 });
  });

  it('asks week by week: the odd weeks being over says nothing of the even', () => {
    const odd = [lesson(MON, 480, { recurrence: 'ODD_WEEKS' }), lesson(MON, 600, { recurrence: 'ODD_WEEKS' })];
    const even = lesson(MON, 720, { recurrence: 'EVEN_WEEKS' });
    expect(distributionWorsened(onceADay, [...odd, even], [...odd, even, lesson(MON, 840, { recurrence: 'EVEN_WEEKS' })])).toEqual({ kind: 'PER_DAY', dayOfWeek: MON, count: 2, max: 1 });
    // A lesson of the even weeks beside one of the odd is one Monday lesson in any week.
    const one = lesson(MON, 480, { recurrence: 'ODD_WEEKS' });
    expect(distributionWorsened(onceADay, [one], [one, lesson(MON, 600, { recurrence: 'EVEN_WEEKS' })])).toBeNull();
  });

  it('reads dates: an autumn lesson and a spring lesson are in no week together', () => {
    const there = lesson(MON, 480, autumn);
    expect(distributionWorsened(onceADay, [there], [there, lesson(MON, 600, spring)], YEAR)).toBeNull();
    expect(distributionWorsened(onceADay, [there], [there, lesson(MON, 600, autumn)], YEAR)).toMatchObject({ kind: 'PER_DAY' });
  });

  it('finds a pair of days too close that the week did not hold, and not one it held', () => {
    const [mon, tue] = [lesson(MON), lesson(TUE)];
    expect(distributionWorsened(notInARow, [mon], [mon, tue])).toEqual({ kind: 'DAYS_APART', firstDay: MON, secondDay: TUE, min: 2 });
    expect(distributionWorsened(notInARow, [mon, tue], [mon, tue, lesson(MON, 600)])).toBeNull();
    expect(distributionWorsened(notInARow, [mon], [mon, lesson(WED)])).toBeNull();
  });

  it('counts a pair mended and another made as a new one', () => {
    const [mon, tue, thu] = [lesson(MON), lesson(TUE), lesson(THU)];
    expect(distributionWorsened(notInARow, [mon, tue, thu], [{ ...mon, dayOfWeek: WED }, tue, thu])).toEqual({ kind: 'DAYS_APART', firstDay: TUE, secondDay: WED, min: 2 });
  });

  it('tells two pairs with the same first day apart', () => {
    // Tre dagar mellan, tisdag, onsdag och fredag ligger redan. Fredagens lektion till torsdag gör två nya par, och båda börjar på en dag som redan har ett brutet par.
    const [tue, wed, fri] = [lesson(TUE), lesson(WED), lesson(5)];
    expect(distributionWorsened({ maxLessonsPerDay: null, minDaysBetween: 3 }, [tue, wed, fri], [tue, wed, { ...fri, dayOfWeek: THU }])).toMatchObject({ kind: 'DAYS_APART', secondDay: THU });
  });
});

describe('teacherDayWorsened', () => {
  const rule = (over: Partial<TeacherDayRule>): TeacherDayRule => ({ maxTeachingMinutesPerDay: null, maxTeachingDaysPerWeek: null, maxConsecutiveTeachingMinutes: null, consecutiveBreakMinutes: null, ...over });
  const cap = rule({ maxTeachingMinutesPerDay: 120 });
  const twoDays = rule({ maxTeachingDaysPerWeek: 2 });

  it('finds minutes over the cap that the day did not have, counting an overlap once', () => {
    const [a, b] = [lesson(MON), lesson(MON, 540)];
    expect(teacherDayWorsened(cap, [a, b], [a, b, lesson(MON, 540)])).toBeNull();
    expect(teacherDayWorsened(cap, [a, b], [a, b, lesson(MON, 660)])).toEqual({ kind: 'DAILY_CAP', dayOfWeek: MON, minutes: 180, cap: 120 });
  });

  it('leaves a day over the cap already alone unless its minutes grow', () => {
    const day = [lesson(MON), lesson(MON, 600), lesson(MON, 720)];
    expect(teacherDayWorsened(cap, day, [...day, lesson(TUE)])).toBeNull();
    expect(teacherDayWorsened(cap, day, [...day.slice(1), { ...day[0]!, startMinutes: 840, endMinutes: 900 }])).toBeNull();
    expect(teacherDayWorsened(cap, day, [...day, lesson(MON, 840)])).toMatchObject({ kind: 'DAILY_CAP', minutes: 240 });
  });

  it('finds a teaching day more than the post has', () => {
    const [mon, tue] = [lesson(MON), lesson(TUE)];
    expect(teacherDayWorsened(twoDays, [mon, tue], [mon, tue, lesson(WED)])).toEqual({ kind: 'WORK_DAYS', days: 3, max: 2 });
    expect(teacherDayWorsened(twoDays, [mon, tue], [mon, tue, lesson(TUE, 600)])).toBeNull();
  });

  it('asks the days week by week', () => {
    const odd = [lesson(MON, 480, { recurrence: 'ODD_WEEKS' }), lesson(TUE, 480, { recurrence: 'ODD_WEEKS' })];
    // Wednesday in the even weeks is a first day there, and a third in none.
    expect(teacherDayWorsened(twoDays, odd, [...odd, lesson(WED, 480, { recurrence: 'EVEN_WEEKS' })])).toBeNull();
    expect(teacherDayWorsened(twoDays, odd, [...odd, lesson(WED, 480, { recurrence: 'ODD_WEEKS' })])).toMatchObject({ kind: 'WORK_DAYS' });
  });

  it('says nothing of teaching in a row, which is a wish, and nothing without a hard limit', () => {
    const stretch = rule({ maxConsecutiveTeachingMinutes: 60, consecutiveBreakMinutes: 15 });
    expect(teacherDayWorsened(stretch, [lesson(MON)], [lesson(MON), lesson(MON, 540)])).toBeNull();
    expect(teacherDayWorsened(rule({}), [], [lesson(MON)])).toBeNull();
  });
});
