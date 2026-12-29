import { lockedNightsShort, teacherTimesBreaches, teacherTimesOf, teacherTimesWorsened, type ClosedTime, type TeacherTimesLesson, type TeacherTimesRule } from './teacher-times';

const clock = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

let ids = 0;
const lesson = (dayOfWeek: number, start: string, end: string, more: Partial<TeacherTimesLesson> = {}): TeacherTimesLesson => ({
  id: `l${++ids}`,
  dayOfWeek,
  startMinutes: clock(start),
  endMinutes: clock(end),
  ...more,
});

const closed = (dayOfWeek: number, start: string, end: string): ClosedTime => ({ dayOfWeek, startMinutes: clock(start), endMinutes: clock(end) });

const LUNCH: TeacherTimesRule = { lunch: { startMinutes: clock('11:00'), endMinutes: clock('13:00'), minutes: 30 }, restMinutes: null };
const REST: TeacherTimesRule = { lunch: null, restMinutes: 16 * 60 };

const worsened = (rule: TeacherTimesRule, before: TeacherTimesLesson[], arriving: TeacherTimesLesson[], reserved: ClosedTime[] = []) =>
  teacherTimesWorsened(rule, before, [...before, ...arriving], reserved);

describe('teacherTimesOf', () => {
  const row = { lunchMinutes: 30, lunchStart: clock('10:32'), lunchEnd: clock('13:28'), restMinutes: null };

  it('rounds the window inward to the grid, as the generator does', () => {
    expect(teacherTimesOf(row)).toEqual({ lunch: { startMinutes: clock('10:35'), endMinutes: clock('13:25'), minutes: 30 }, restMinutes: null });
  });

  it('holds the window to the school day and owes no more than the window holds', () => {
    expect(teacherTimesOf({ ...row, lunchMinutes: 60, lunchStart: clock('07:00'), lunchEnd: clock('08:45') })?.lunch).toEqual({
      startMinutes: clock('08:00'),
      endMinutes: clock('08:45'),
      minutes: 45,
    });
  });

  it('asks no lunch of a window outside the school day, and nothing of a rule with neither', () => {
    expect(teacherTimesOf({ ...row, lunchStart: clock('18:00'), lunchEnd: clock('19:00') })).toBeNull();
    expect(teacherTimesOf({ lunchMinutes: null, lunchStart: null, lunchEnd: null, restMinutes: null })).toBeNull();
    expect(teacherTimesOf({ lunchMinutes: null, lunchStart: null, lunchEnd: null, restMinutes: 660 })).toEqual({ lunch: null, restMinutes: 660 });
  });
});

describe('teacherTimesWorsened: the lunch', () => {
  const morning = lesson(1, '10:00', '11:30');

  it('finds the lesson that leaves less than the lunch inside the window', () => {
    expect(worsened(LUNCH, [morning], [lesson(1, '11:55', '13:00')])).toEqual({ kind: 'LUNCH', dayOfWeek: 1, minutes: 30 });
  });

  it('allows the exact fit', () => {
    expect(worsened(LUNCH, [morning], [lesson(1, '12:00', '13:00')])).toBeNull();
  });

  it('counts the corridor after a lesson, not before it', () => {
    expect(worsened(LUNCH, [lesson(1, '10:00', '11:30', { afterMinutes: 5 })], [lesson(1, '12:00', '13:00')])).toEqual({ kind: 'LUNCH', dayOfWeek: 1, minutes: 30 });
    expect(worsened(LUNCH, [morning], [lesson(1, '12:00', '13:00', { afterMinutes: 30 })])).toBeNull();
  });

  it('lets a week that misses some lunch already take no more of it, and lets what takes none past', () => {
    // 11:30 to 11:55 is all there is: five minutes short.
    const short = [morning, lesson(1, '11:55', '13:00')];
    expect(worsened(LUNCH, short, [lesson(1, '08:00', '09:00')])).toBeNull();
    expect(worsened(LUNCH, short, [lesson(1, '12:00', '12:30')])).toBeNull();
    expect(worsened(LUNCH, short, [lesson(1, '11:30', '11:40')])).toEqual({ kind: 'LUNCH', dayOfWeek: 1, minutes: 30 });
  });

  it('owes no lunch on a day whose whole window is reserved, and counts a reservation of part of it', () => {
    const over = lesson(1, '11:00', '13:00');
    expect(worsened(LUNCH, [], [over], [closed(1, '10:00', '14:00')])).toBeNull();
    expect(worsened(LUNCH, [], [over], [closed(2, '10:00', '14:00')])).toEqual({ kind: 'LUNCH', dayOfWeek: 1, minutes: 30 });
    expect(worsened(LUNCH, [], [lesson(1, '12:00', '13:00')], [closed(1, '11:00', '11:45')])).toEqual({ kind: 'LUNCH', dayOfWeek: 1, minutes: 30 });
    expect(worsened(LUNCH, [], [lesson(1, '12:15', '13:00')], [closed(1, '11:00', '11:45')])).toBeNull();
  });

  it('asks every week for itself: an odd week that eats early and an even week that eats late both eat', () => {
    const odd = lesson(1, '11:40', '13:00', { recurrence: 'ODD_WEEKS' });
    expect(worsened(LUNCH, [odd], [lesson(1, '11:00', '12:20', { recurrence: 'EVEN_WEEKS' })])).toBeNull();
    // In the same week they leave nothing.
    expect(worsened(LUNCH, [odd], [lesson(1, '11:00', '12:20', { recurrence: 'ODD_WEEKS' })])).toEqual({ kind: 'LUNCH', dayOfWeek: 1, minutes: 30 });
  });

  it('asks only the days a lesson arrives on', () => {
    expect(worsened(LUNCH, [lesson(2, '11:00', '13:00')], [lesson(1, '08:00', '09:00')])).toBeNull();
  });
});

describe('teacherTimesWorsened: the rest', () => {
  const evening = lesson(1, '16:00', '17:00');

  it('finds the morning that comes too soon, and the evening that runs too late', () => {
    // 17:00 to 08:00 is fifteen hours, sixteen are asked.
    expect(worsened(REST, [evening], [lesson(2, '08:00', '09:00')])).toEqual({ kind: 'REST', firstDay: 1, secondDay: 2, min: 960 });
    expect(worsened(REST, [lesson(2, '08:00', '09:00')], [evening])).toEqual({ kind: 'REST', firstDay: 1, secondDay: 2, min: 960 });
    expect(worsened(REST, [evening], [lesson(2, '09:00', '10:00')])).toBeNull();
  });

  it('asks no rest from Friday to Monday, nor across a free day', () => {
    expect(worsened(REST, [lesson(5, '16:00', '17:00')], [lesson(1, '08:00', '09:00')])).toBeNull();
    expect(worsened(REST, [evening], [lesson(3, '08:00', '09:00')])).toBeNull();
  });

  it('lets a night that is short already become no shorter', () => {
    const short = [evening, lesson(2, '08:00', '09:00')];
    expect(worsened(REST, short, [lesson(2, '10:00', '11:00')])).toBeNull();
    expect(worsened(REST, short, [lesson(1, '17:00', '18:00')])).toEqual({ kind: 'REST', firstDay: 1, secondDay: 2, min: 960 });
  });

  it('counts an evening of the odd weeks against no morning of the even ones', () => {
    const odd = lesson(1, '16:00', '17:00', { recurrence: 'ODD_WEEKS' });
    expect(worsened(REST, [odd], [lesson(2, '08:00', '09:00', { recurrence: 'EVEN_WEEKS' })])).toBeNull();
    expect(worsened(REST, [odd], [lesson(2, '08:00', '09:00', { recurrence: 'ODD_WEEKS' })])).not.toBeNull();
  });

  it('is shortened by no reservation', () => {
    expect(worsened(REST, [], [lesson(2, '08:00', '09:00')], [closed(1, '16:00', '18:00')])).toBeNull();
  });
});

describe('teacherTimesBreaches', () => {
  const told = (rule: TeacherTimesRule, lessons: TeacherTimesLesson[], edited: TeacherTimesLesson) => teacherTimesBreaches(rule, lessons, [], new Set([edited.id]));

  it('names the lunch the written lesson takes part in, short before the write or not', () => {
    const over = lesson(1, '11:00', '12:40');
    const written = lesson(1, '12:40', '13:30');
    expect(told(LUNCH, [over, written], written)).toEqual([{ kind: 'LUNCH', dayOfWeek: 1, minutes: 30, lessonIds: [written.id] }]);
  });

  it('says nothing of a lunch the written lesson is outside, however short it is', () => {
    const over = lesson(1, '11:00', '13:00');
    const written = lesson(1, '14:00', '15:00');
    expect(told(LUNCH, [over, written], written)).toEqual([]);
    expect(told(LUNCH, [over], written)).toEqual([]);
  });

  it('names the night the written lesson cuts, from either end of it', () => {
    const evening = lesson(1, '16:00', '17:00');
    const morning = lesson(2, '08:00', '09:00');
    const later = lesson(2, '13:00', '14:00');
    for (const written of [evening, morning]) {
      expect(told(REST, [evening, morning, later], written)).toEqual([{ kind: 'REST', firstDay: 1, secondDay: 2, min: 960, lessonIds: [written.id] }]);
    }
    expect(told(REST, [evening, morning, later], later)).toEqual([]);
  });

  it('asks each week for itself', () => {
    const odd = lesson(1, '16:00', '17:00', { recurrence: 'ODD_WEEKS' });
    const written = lesson(2, '08:00', '09:00', { recurrence: 'EVEN_WEEKS' });
    expect(told(REST, [odd, written], written)).toEqual([]);
  });
});

describe('lockedNightsShort', () => {
  const short = (locks: TeacherTimesLesson[], minutes = 16 * 60) => lockedNightsShort(minutes, locks);
  const evening = (more: Partial<TeacherTimesLesson> = {}) => lesson(1, '18:00', '19:00', more);
  const morning = (more: Partial<TeacherTimesLesson> = {}) => lesson(2, '08:00', '09:00', more);

  it('names a night two locked lessons leave short, and none that they keep to the minute', () => {
    expect(short([evening(), morning()])).toEqual([{ firstDay: 1, weeks: 'ALL' }]);
    expect(short([evening(), morning()], 13 * 60)).toEqual([]);
    expect(short([evening(), morning()], 13 * 60 + 1)).toEqual([{ firstDay: 1, weeks: 'ALL' }]);
  });

  it('takes the latest of the evening and the earliest of the morning, on the grid', () => {
    // 19:01 ends at 19:05 and 07:59 begins at 07:55, as the engine rounds them: 770 minutes.
    const locks = [lesson(1, '08:00', '09:00'), lesson(1, '18:00', '19:01'), lesson(2, '07:59', '09:00'), lesson(2, '15:00', '16:00')];
    expect(short(locks, 770)).toEqual([]);
    expect(short(locks, 775)).toEqual([{ firstDay: 1, weeks: 'ALL' }]);
  });

  it('says which weeks, and pairs no lesson of odd weeks with one of even', () => {
    expect(short([evening({ recurrence: 'ODD_WEEKS' }), morning()])).toEqual([{ firstDay: 1, weeks: 'ODD' }]);
    expect(short([evening(), morning({ recurrence: 'EVEN_WEEKS' })])).toEqual([{ firstDay: 1, weeks: 'EVEN' }]);
    expect(short([evening({ recurrence: 'ODD_WEEKS' }), morning({ recurrence: 'EVEN_WEEKS' })])).toEqual([]);
    expect(
      short([evening({ recurrence: 'ODD_WEEKS' }), morning({ recurrence: 'ODD_WEEKS' }), evening({ recurrence: 'EVEN_WEEKS' }), morning({ recurrence: 'EVEN_WEEKS' })]),
    ).toEqual([{ firstDay: 1, weeks: 'ALL' }]);
  });

  it('pairs no two lessons whose dates never meet in a week', () => {
    const year = { startDate: '2026-08-17', endDate: '2027-06-11' };
    const autumn = { startDate: '2026-08-17', endDate: '2026-12-18' };
    const spring = { startDate: '2027-01-11', endDate: '2027-06-11' };
    expect(lockedNightsShort(16 * 60, [evening(autumn), morning(spring)], year)).toEqual([]);
    expect(lockedNightsShort(16 * 60, [evening(spring), morning(spring)], year)).toEqual([{ firstDay: 1, weeks: 'ALL' }]);
  });

  it('asks nothing across a weekend, of one day, or of a lesson with no length', () => {
    expect(short([lesson(5, '18:00', '19:00'), lesson(1, '08:00', '09:00'), lesson(2, '18:00', '19:00'), lesson(2, '08:00', '09:00')])).toEqual([]);
    expect(short([evening(), lesson(2, '08:00', '08:00')])).toEqual([]);
  });
});
