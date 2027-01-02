import { byPersonAndWeek, weekOf } from './notice-weeks';

const STOCKHOLM = 'Europe/Stockholm';
const lesson = (id: string, startsAt: string) => ({ id, startsAt: new Date(startsAt) });

describe('weekOf: the ISO week of the lesson’s day on the school’s clock', () => {
  it('reads the day where the school is, not in UTC', () => {
    // 23:30 UTC on Sunday 10 January is Monday the 11th in Stockholm.
    expect(weekOf(new Date('2027-01-10T23:30:00.000Z'), STOCKHOLM)).toEqual({ monday: '2027-01-11', week: 2 });
    expect(weekOf(new Date('2027-01-10T22:30:00.000Z'), STOCKHOLM)).toEqual({ monday: '2027-01-04', week: 1 });
  });

  it('keeps the week that crosses the year whole', () => {
    for (const day of ['2026-12-28', '2026-12-31', '2027-01-01', '2027-01-03']) {
      expect(weekOf(new Date(`${day}T10:00:00.000Z`), STOCKHOLM)).toEqual({ monday: '2026-12-28', week: 53 });
    }
    expect(weekOf(new Date('2027-01-04T10:00:00.000Z'), STOCKHOLM)).toEqual({ monday: '2027-01-04', week: 1 });
  });
});

describe('byPersonAndWeek', () => {
  const monday = lesson('b', '2027-01-11T08:00:00.000Z');
  const wednesday = lesson('a', '2027-01-13T08:00:00.000Z');
  const nextWeek = lesson('c', '2027-01-18T08:00:00.000Z');

  it('gathers each person’s lessons of a week, in day and time order, each once', () => {
    const weeks = byPersonAndWeek(
      [
        { userId: 'u1', lesson: wednesday },
        { userId: 'u1', lesson: nextWeek },
        { userId: 'u2', lesson: wednesday },
        { userId: 'u1', lesson: monday },
        { userId: 'u1', lesson: wednesday },
      ],
      STOCKHOLM,
    );
    expect(weeks.map((week) => [week.userId, week.monday, week.week, week.lessons.map((one) => one.id)])).toEqual([
      ['u1', '2027-01-11', 2, ['b', 'a']],
      ['u1', '2027-01-18', 3, ['c']],
      ['u2', '2027-01-11', 2, ['a']],
    ]);
  });

  it('orders two lessons at one time by id, so that the same press says the same thing twice', () => {
    const twins = [lesson('y', '2027-01-11T08:00:00.000Z'), lesson('x', '2027-01-11T08:00:00.000Z')];
    const [week] = byPersonAndWeek(twins.map((one) => ({ userId: 'u', lesson: one })), STOCKHOLM);
    expect(week!.lessons.map((one) => one.id)).toEqual(['x', 'y']);
  });
});
