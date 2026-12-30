import { HOURS, MINUTES, monthGrid, monthOf, shiftMonth } from './calendar';

describe('monthGrid', () => {
  it('lays March 2027 from its Monday, with the days outside it empty', () => {
    const weeks = monthGrid({ year: 2027, month: 3 });
    expect(weeks).toHaveLength(5);
    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]).toEqual(['2027-03-01', '2027-03-02', '2027-03-03', '2027-03-04', '2027-03-05', '2027-03-06', '2027-03-07']);
    expect(weeks[4]).toEqual(['2027-03-29', '2027-03-30', '2027-03-31', null, null, null, null]);
  });

  it('starts late in the week when the first is a Sunday, and counts a leap day', () => {
    expect(monthGrid({ year: 2027, month: 8 })[0]).toEqual([null, null, null, null, null, null, '2027-08-01']);
    expect(monthGrid({ year: 2028, month: 2 }).flat().filter(Boolean)).toHaveLength(29);
  });
});

describe('monthOf and shiftMonth', () => {
  it('goes over the turn of the year both ways', () => {
    expect(monthOf('2027-12-31')).toEqual({ year: 2027, month: 12 });
    expect(shiftMonth({ year: 2027, month: 12 }, 1)).toEqual({ year: 2028, month: 1 });
    expect(shiftMonth({ year: 2027, month: 1 }, -1)).toEqual({ year: 2026, month: 12 });
  });
});

describe('the clock’s choices', () => {
  it('is the hours of a school day and every fifth minute', () => {
    expect([HOURS[0], HOURS.at(-1), MINUTES[0], MINUTES.at(-1), MINUTES.length]).toEqual(['06', '20', '00', '55', 12]);
  });
});
