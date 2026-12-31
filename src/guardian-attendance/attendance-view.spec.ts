import { attendanceMonths, type AttendanceRow } from './attendance-view';

const row = (day: string, from: string, to: string, status: AttendanceRow['status'], extra: Partial<AttendanceRow> = {}): AttendanceRow => ({
  day: new Date(`${day}T00:00:00.000Z`),
  // Stockholm in winter is UTC+1.
  startsAt: new Date(`${day}T${from}:00.000+01:00`),
  endsAt: new Date(`${day}T${to}:00.000+01:00`),
  subject: 'Matematik',
  status,
  cover: null,
  ...extra,
});

const months = (rows: AttendanceRow[], today = '2027-01-15') => attendanceMonths(rows, today, 'Europe/Stockholm');

describe('attendanceMonths', () => {
  it('sums the lessons’ minutes by excused and unexcused and counts late arrivals, which have no minutes', () => {
    const [month] = months([
      row('2027-01-11', '08:00', '09:00', 'EXCUSED', { cover: 'REPORTED' }),
      row('2027-01-11', '09:00', '09:40', 'ABSENT'),
      row('2027-01-11', '10:00', '11:00', 'LATE'),
      row('2027-01-11', '11:00', '12:00', 'PRESENT'),
    ]);
    expect(month).toMatchObject({
      month: '2027-01',
      lessons: 4,
      unreported: 0,
      sums: { excusedMinutes: 60, unexcusedMinutes: 40, lateCount: 1 },
    });
    expect(month!.days).toEqual([
      {
        date: '2027-01-11',
        sums: { excusedMinutes: 60, unexcusedMinutes: 40, lateCount: 1 },
        lessons: [
          { start: '08:00', end: '09:00', subject: 'Matematik', mark: 'EXCUSED', cover: 'REPORTED' },
          { start: '09:00', end: '09:40', subject: 'Matematik', mark: 'ABSENT', cover: null },
          { start: '10:00', end: '11:00', subject: 'Matematik', mark: 'LATE', cover: null },
        ],
      },
    ]);
  });

  it('gives no sum where half of the lessons or more are not reported, for the month and for the day alike', () => {
    const [half] = months([row('2027-01-11', '08:00', '09:00', 'ABSENT'), row('2027-01-12', '08:00', '09:00', null)]);
    expect(half).toMatchObject({ lessons: 2, unreported: 1, sums: null });
    // The day with the absence has its own basis; the unreported day has none.
    expect(half!.days.map((day) => [day.date, day.sums === null])).toEqual([
      ['2027-01-12', true],
      ['2027-01-11', false],
    ]);

    const [less] = months([
      row('2027-01-11', '08:00', '09:00', 'ABSENT'),
      row('2027-01-11', '09:00', '10:00', 'PRESENT'),
      row('2027-01-12', '08:00', '09:00', null),
    ]);
    expect(less!.sums).toEqual({ excusedMinutes: 0, unexcusedMinutes: 60, lateCount: 0 });
  });

  it('says today’s unmarked lesson is not reported yet and counts it in neither number', () => {
    const [month] = months(
      [row('2027-01-14', '08:00', '09:00', null), row('2027-01-15', '08:00', '09:00', null), row('2027-01-15', '09:00', '10:00', 'PRESENT')],
      '2027-01-15',
    );
    expect(month).toMatchObject({ lessons: 2, unreported: 1 });
    expect(month!.days.map((day) => [day.date, day.lessons.map((lesson) => lesson.mark)])).toEqual([
      ['2027-01-15', ['NOT_REPORTED_YET']],
      ['2027-01-14', ['NOT_REPORTED']],
    ]);
  });

  it('lists no day without a lesson to say something of, and still counts its lessons', () => {
    const [month] = months([row('2027-01-11', '08:00', '09:00', 'PRESENT')]);
    expect(month).toMatchObject({ lessons: 1, unreported: 0, sums: { excusedMinutes: 0, unexcusedMinutes: 0, lateCount: 0 }, days: [] });
  });

  it('orders months and days newest first, and a day’s lessons by the clock whatever order the rows came in', () => {
    const all = months(
      [
        row('2026-12-02', '10:00', '11:00', 'ABSENT'),
        row('2027-01-11', '13:00', '14:00', 'ABSENT'),
        row('2027-01-11', '08:00', '09:00', 'ABSENT'),
        row('2027-01-12', '08:00', '09:00', 'ABSENT'),
      ],
    );
    expect(all.map((month) => month.month)).toEqual(['2027-01', '2026-12']);
    expect(all[0]!.days.map((day) => [day.date, day.lessons.map((lesson) => lesson.start)])).toEqual([
      ['2027-01-12', ['08:00']],
      ['2027-01-11', ['08:00', '13:00']],
    ]);
  });
});
