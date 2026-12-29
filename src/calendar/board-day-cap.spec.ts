import { capWeeksFor, capWeeksOfYear, dayCapPassed, mostOnDay, type CapLesson } from './board-day-cap';

const lesson = (over: Partial<CapLesson> = {}): CapLesson => ({ startDate: null, endDate: null, ...over });
const many = (count: number, over: Partial<CapLesson> = {}): CapLesson[] => Array.from({ length: count }, () => lesson(over));
const year = { span: { startDate: '2026-08-17', endDate: '2027-06-11' } };
const weeks = (lessons: readonly CapLesson[]) => capWeeksFor(lessons, () => capWeeksOfYear(year));
const MONDAY = 1;

describe('the day cap of the board', () => {
  it('counts lessons of the day and refuses only an added one past the cap', () => {
    const before = many(6);
    const after = [...before, lesson()];
    expect(dayCapPassed(before, after, 6, MONDAY, weeks(after))).toBe(7);
    expect(dayCapPassed(many(5), many(6), 6, MONDAY, weeks(many(6)))).toBeNull();
  });

  it('leaves a day that already passes the cap free to move off and within', () => {
    const before = many(8);
    expect(dayCapPassed(before, many(8), 6, MONDAY, weeks(before))).toBeNull();
    expect(dayCapPassed(before, many(7), 6, MONDAY, weeks(before))).toBeNull();
    expect(dayCapPassed(before, many(9), 6, MONDAY, weeks(before))).toBe(9);
  });

  it('counts the odd week and the even week apart', () => {
    const before = [...many(5), lesson({ recurrence: 'ODD_WEEKS' })];
    const even = [...before, lesson({ recurrence: 'EVEN_WEEKS' })];
    expect(dayCapPassed(before, even, 6, MONDAY, weeks(even))).toBeNull();
    const odd = [...before, lesson({ recurrence: 'ODD_WEEKS' })];
    expect(dayCapPassed(before, odd, 6, MONDAY, weeks(odd))).toBe(7);
    expect(mostOnDay(even, MONDAY, weeks(even))).toBe(6);
  });

  it('counts the parts of the year that dated lessons make apart', () => {
    const autumn = lesson({ startDate: '2026-08-17', endDate: '2026-12-20' });
    const spring = lesson({ startDate: '2027-01-11', endDate: '2027-06-11' });
    const before = [...many(5), autumn];
    const added = [...before, spring];
    expect(dayCapPassed(before, added, 6, MONDAY, weeks(added))).toBeNull();
    const again = [...before, lesson({ startDate: '2026-10-05', endDate: '2026-10-11' })];
    expect(dayCapPassed(before, again, 6, MONDAY, weeks(again))).toBe(7);
  });

  it('asks the date of the lesson weekday, not of the week', () => {
    // 2026-09-07 is a Monday: a lesson from the Wednesday holds no Monday of that week.
    const fromWednesday = lesson({ startDate: '2026-09-09', endDate: '2026-09-13' });
    const set = [...many(6), fromWednesday];
    expect(dayCapPassed(many(6), set, 6, MONDAY, weeks(set))).toBeNull();
    expect(dayCapPassed(many(6), set, 6, 3, weeks(set))).toBe(7);
  });

  it('does not count in a week no one has school', () => {
    const closed = { span: year.span, schoolDays: { breaks: [{ startDate: new Date('2026-10-26'), endDate: new Date('2026-11-01'), minGradeLevel: null, maxGradeLevel: null }], grades: [5] } };
    const inTheBreak = lesson({ startDate: '2026-10-26', endDate: '2026-11-01' });
    const set = [...many(6), inTheBreak];
    expect(dayCapPassed(many(6), set, 6, MONDAY, capWeeksFor(set, () => capWeeksOfYear(closed)))).toBeNull();
    expect(dayCapPassed(many(6), set, 6, MONDAY, weeks(set))).toBe(7);
  });
});
