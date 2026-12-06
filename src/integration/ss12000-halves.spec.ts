import { hasBands, shownHalves, type BandedLesson } from './ss12000-halves';

const day = (value: string | null): Date | null => (value ? new Date(`${value}T00:00:00.000Z`) : null);
/** A lesson of a chain: its id, the lesson it was cut from, and its weeks. */
const half = (id: string, splitOfId: string | null, from: string | null, to: string | null, extra: Partial<BandedLesson> = {}): BandedLesson => ({
  id,
  splitOfId,
  startDate: day(from),
  endDate: day(to),
  ...extra,
});

describe('shownHalves (SS12000 v1, E6-2b M-4)', () => {
  const A = half('a', null, null, '2026-10-30');
  const B = half('b', 'a', '2026-11-02', null);

  it('shows the half that applies today and hides the other, by the id that stands for it', () => {
    expect(shownHalves([A, B], '2026-11-10')).toEqual(new Map([['a', 'b']]));
    expect(shownHalves([A, B], '2026-10-20')).toEqual(new Map([['b', 'a']]));
  });

  it('takes the day a half ends and the day the next begins as theirs (the weeks are whole days, both ends inclusive)', () => {
    expect(shownHalves([A, B], '2026-10-30')).toEqual(new Map([['b', 'a']]));
    expect(shownHalves([A, B], '2026-11-02')).toEqual(new Map([['a', 'b']]));
  });

  it('shows the nearest when none applies: the one that begins next, else the one that ended last', () => {
    const early = half('a', null, '2026-12-01', '2026-12-10');
    const late = half('b', 'a', '2026-12-11', '2026-12-20');
    expect(shownHalves([late, early], '2026-11-01')).toEqual(new Map([['b', 'a']]));
    expect(shownHalves([early, late], '2027-01-15')).toEqual(new Map([['a', 'b']]));
    // A gap between two halves (a half that was cut out and never run in its weeks again): the one ahead, not the one behind.
    const gapA = half('a', null, null, '2026-10-30');
    const gapB = half('b', 'a', '2026-12-01', null);
    expect(shownHalves([gapA, gapB], '2026-11-10')).toEqual(new Map([['a', 'b']]));
  });

  it('shows one of three halves of a chain cut twice, and hides the others', () => {
    const first = half('a', null, null, '2026-10-30');
    const middle = half('b', 'a', '2026-11-02', '2026-11-27');
    const last = half('c', 'b', '2026-11-30', null);
    expect(shownHalves([first, middle, last], '2026-11-10')).toEqual(
      new Map([
        ['a', 'b'],
        ['c', 'b'],
      ]),
    );
    expect(shownHalves([last, middle, first], '2026-12-24')).toEqual(
      new Map([
        ['a', 'c'],
        ['b', 'c'],
      ]),
    );
  });

  it('gives the same answer whatever the order the lessons come in', () => {
    const first = half('a', null, null, '2026-10-30');
    const middle = half('b', 'a', '2026-11-02', '2026-11-27');
    const last = half('c', 'b', '2026-11-30', null);
    const all = [first, middle, last];
    const orders = [all, [...all].reverse(), [middle, last, first], [last, first, middle]];
    for (const order of orders) expect(shownHalves(order, '2026-11-10')).toEqual(shownHalves(all, '2026-11-10'));
  });

  it('keeps a chain to itself: two cut lessons and one that was never cut', () => {
    const other = half('x', null, null, '2026-10-30');
    const otherCut = half('y', 'x', '2026-11-02', null);
    const never = half('n', null, null, null);
    expect(shownHalves([A, B, other, otherCut, never], '2026-11-10')).toEqual(
      new Map([
        ['a', 'b'],
        ['x', 'y'],
      ]),
    );
  });

  it('shows the half that began last when the weeks of two overlap, and the lower id when they begin together', () => {
    const wide = half('a', null, null, null);
    const narrow = half('b', 'a', '2026-11-02', null);
    expect(shownHalves([wide, narrow], '2026-11-10')).toEqual(new Map([['a', 'b']]));
    const twinA = half('a', null, '2026-11-02', null);
    const twinB = half('b', 'a', '2026-11-02', null);
    expect(shownHalves([twinB, twinA], '2026-11-10')).toEqual(new Map([['b', 'a']]));
  });

  it('never shows a lesson that is set aside, though the chain runs through it', () => {
    const first = half('a', null, null, '2026-10-30');
    const middle = half('b', 'a', '2026-11-02', '2026-11-27', { isParked: true });
    const last = half('c', 'b', '2026-11-30', null);
    // Today is in the parked half's weeks: of the two that can be shown the next one is.
    expect(shownHalves([first, middle, last], '2026-11-10')).toEqual(new Map([['a', 'c']]));
    // A chain whose only other half is parked has one to show and nothing to hide.
    expect(shownHalves([first, half('b', 'a', '2026-11-02', null, { isParked: true })], '2026-11-10')).toEqual(new Map());
  });

  it('hides nothing for a lesson that was never cut, a band to a lesson that is not in the list, or a lesson with no band at all', () => {
    expect(shownHalves([half('a', null, null, null)], '2026-11-10')).toEqual(new Map());
    expect(shownHalves([half('b', 'gone', '2026-11-02', null)], '2026-11-10')).toEqual(new Map());
    expect(shownHalves([{ id: 'c' }, { id: 'd' }], '2026-11-10')).toEqual(new Map());
    expect(shownHalves([], '2026-11-10')).toEqual(new Map());
  });

  it('ends on a ring of bands, which the table’s keys do not make', () => {
    const one = half('a', 'b', null, '2026-10-30');
    const two = half('b', 'a', '2026-11-02', null);
    expect(() => shownHalves([one, two], '2026-11-10')).not.toThrow();
  });
});

describe('hasBands', () => {
  it('is true for a list with a lesson cut from another and false otherwise, a missing band as none', () => {
    expect(hasBands([{ id: 'a' }, { id: 'b', splitOfId: null }])).toBe(false);
    expect(hasBands([{ id: 'a' }, { id: 'b', splitOfId: 'a' }])).toBe(true);
    expect(hasBands([])).toBe(false);
  });
});
