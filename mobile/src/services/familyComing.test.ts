import { apiRequest } from './api';
import { fetchFamilyComing, knownItems, longerRange, mayShowMore, weeksOf, type ComingItem } from './familyComing';

jest.mock('./api', () => ({ apiRequest: jest.fn(async () => null) }));

const item = (id: string, date: string, type: string = 'EXAM'): ComingItem => ({
  type: type as ComingItem['type'],
  id,
  date,
  subject: 'Matematik',
  subjectColor: null,
  title: id,
  details: null,
  start: null,
  end: null,
  cancelled: false,
});

describe('fetchFamilyComing', () => {
  it('asks for the pupil at the gateway’s own range, and for a period when one is given', async () => {
    await fetchFamilyComing('a b', null);
    await fetchFamilyComing('c1', { from: '2026-12-31', to: '2027-03-25' });
    expect(jest.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([
      '/api/v1/family/coming?studentId=a%20b',
      '/api/v1/family/coming?studentId=c1&from=2026-12-31&to=2027-03-25',
    ]);
    // Never kept on the phone, by the app or by the phone's HTTP cache.
    expect(jest.mocked(apiRequest).mock.calls.map(([, options]) => options)).toEqual([{ noStore: true }, { noStore: true }]);
  });
});

describe('four weeks more', () => {
  it('adds them, never past the longest period the gateway answers', () => {
    expect(longerRange({ from: '2026-10-20', to: '2026-12-14' })).toEqual({ from: '2026-10-20', to: '2027-01-11' });
    expect(longerRange({ from: '2026-10-20', to: '2027-10-05' })).toEqual({ from: '2026-10-20', to: '2027-10-20' });
    expect(mayShowMore({ from: '2026-10-20', to: '2027-10-19' })).toBe(true);
    expect(mayShowMore({ from: '2026-10-20', to: '2027-10-20' })).toBe(false);
  });
});

describe('the list by week', () => {
  it('groups by the ISO week, across a new year, in the order given', () => {
    const weeks = weeksOf([item('a', '2026-12-31'), item('b', '2027-01-03'), item('c', '2027-01-04'), item('d', '2027-12-31')]);
    expect(weeks.map((week) => [week.from, week.number, week.items.map((row) => row.id)])).toEqual([
      ['2026-12-28', 53, ['a', 'b']],
      ['2027-01-04', 1, ['c']],
      ['2027-12-27', 52, ['d']],
    ]);
  });
});

describe('a kind this build does not know', () => {
  it('is counted and not drawn', () => {
    const { known, unknown } = knownItems([item('a', '2026-10-22'), item('b', '2026-10-22', 'FIELD_TRIP'), item('c', '2026-10-22', 'HOMEWORK')]);
    expect(known.map((row) => row.id)).toEqual(['a', 'c']);
    expect(unknown).toBe(1);
  });
});
