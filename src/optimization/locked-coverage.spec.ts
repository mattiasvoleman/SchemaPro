import { coverLockedLessons, coverLockedSharedLessons, coveringLessons, lockCoversDemand, type TaughtLesson } from './locked-coverage';

describe('coverLockedLessons', () => {
  it.each<[string, number[], number[], number[]]>([
    // [case, the requirement's lengths, the locked lessons' minutes, what is left]
    ['a locked 40 cancels the 40', [80, 40], [40], [80]],
    ['a locked 80 cancels the 80', [80, 40], [80], [40]],
    ['a locked 50 cancels the nearest, the 40', [80, 40], [50], [80]],
    ['a locked 75 cancels the nearest, the 80', [80, 40], [75], [40]],
    ['a locked 60 is a tie and cancels the shorter', [80, 40], [60], [80]],
    // Nearest can under-deliver: 70 + 40 is 110 of 120, as a 45 on 3 × 60 is today.
    ['a locked 70 cancels the nearest, the 80, and the week is 10 short', [80, 40], [70], [40]],
    ['an exact match is never taken by a nearer guess', [80, 60, 40], [70, 60], [40]],
    ['a locked 80 and a locked 75 cancel both', [80, 40], [80, 75], []],
    ['locks beyond the demand cancel nothing more', [80, 40], [80, 40, 60], []],
    ['no lock leaves every length, longest first', [40, 80], [], [80, 40]],
    ['2 × 60 + 1 × 40 with a locked 45 keeps both hours', [60, 60, 40], [45], [60, 60]],
  ])('%s', (_case, lengths, locked, left) => {
    expect(coverLockedLessons(lengths, locked)).toEqual(left);
  });

  it('is today’s count for a uniform requirement, whatever a lock lasts', () => {
    // Three a week; locks of 60, 45 and 90 minutes each cancel one lesson.
    expect(coverLockedLessons([60, 60, 60], [60])).toEqual([60, 60]);
    expect(coverLockedLessons([60, 60, 60], [45])).toEqual([60, 60]);
    expect(coverLockedLessons([60, 60, 60], [90, 45])).toEqual([60]);
    expect(coverLockedLessons([60, 60, 60], [60, 60, 60, 60])).toEqual([]);
  });

  it('does not change the lengths it is handed', () => {
    const lengths = [80, 40];
    coverLockedLessons(lengths, [40]);
    expect(lengths).toEqual([80, 40]);
  });
});

describe('coverLockedSharedLessons (delade lektioner)', () => {
  const lesson = (minutes: number, teacherId: string | null): TaughtLesson => ({ minutes, teacherId });
  // 9A's three matematik: Anna's two, Bo's one, in the post's order.
  const ma = [lesson(60, 'anna'), lesson(60, 'anna'), lesson(60, 'bo')];

  it.each<[string, TaughtLesson[], TaughtLesson[], TaughtLesson[]]>([
    ['Bo’s own lock answers Bo’s lesson, and Anna’s two are left', ma, [lesson(60, 'bo')], [lesson(60, 'anna'), lesson(60, 'anna')]],
    ['Anna’s own lock answers one of hers', ma, [lesson(60, 'anna')], [lesson(60, 'anna'), lesson(60, 'bo')]],
    ['a lock by a substitute answers the lead’s first', ma, [lesson(60, 'vikarie')], [lesson(60, 'anna'), lesson(60, 'bo')]],
    ['a lock with no teacher answers the lead’s first', ma, [lesson(60, null)], [lesson(60, 'anna'), lesson(60, 'bo')]],
    ['two of Anna’s and Bo’s own leave nothing', ma, [lesson(60, 'anna'), lesson(60, 'bo'), lesson(60, 'anna')], []],
    ['a lock beyond the demand cancels nothing more', ma, [lesson(60, 'x'), lesson(60, 'x'), lesson(60, 'x'), lesson(60, 'x')], []],
    // Idrott 1 × 80 + 1 × 40, Bo the 40.
    ['Bo’s locked 40 answers his 40', [lesson(80, 'anna'), lesson(40, 'bo')], [lesson(40, 'bo')], [lesson(80, 'anna')]],
    ['Anna’s locked 40 answers the 40 by length, Bo’s though it is', [lesson(80, 'anna'), lesson(40, 'bo')], [lesson(40, 'anna')], [lesson(80, 'anna')]],
    ['a locked 70 answers the nearest, the 80', [lesson(80, 'anna'), lesson(40, 'bo')], [lesson(70, 'x')], [lesson(40, 'bo')]],
    ['a locked 60 between them answers the shorter on the tie', [lesson(80, 'anna'), lesson(40, 'bo')], [lesson(60, 'x')], [lesson(80, 'anna')]],
  ])('%s', (_case, lessons, locked, left) => {
    expect(coverLockedSharedLessons(lessons, locked)).toEqual(left);
  });

  it('agrees with coverLockedLessons on the lengths when every lesson is one teacher’s', () => {
    const one = [lesson(80, 'anna'), lesson(60, 'anna'), lesson(40, 'anna')];
    for (const locked of [[70], [60, 50], [45, 45, 45], [80, 40, 100]]) {
      expect(coverLockedSharedLessons(one, locked.map((minutes) => lesson(minutes, 'x'))).map((l) => l.minutes)).toEqual(
        coverLockedLessons([80, 60, 40], locked),
      );
    }
  });
});

describe('coveringLessons (halvor av en lektion delad från en vecka, E6-2)', () => {
  const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
  const lesson = (over: { startDate?: string | null; endDate?: string | null; recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS'; minutes?: number; id?: string } = {}) => ({
    id: over.id ?? 'l',
    recurrence: over.recurrence ?? ('ALL_WEEKS' as const),
    startDate: over.startDate ? day(over.startDate) : null,
    endDate: over.endDate ? day(over.endDate) : null,
    minutes: over.minutes ?? 60,
  });
  const whole = { recurrence: 'ALL_WEEKS' as const, startDate: null, endDate: null };
  const kind = (l: { minutes: number }) => String(l.minutes);

  it('is lockCoversDemand for a lesson that runs the post\'s weeks alone', () => {
    const a = lesson({ id: 'a' });
    expect(lockCoversDemand(a, whole)).toBe(true);
    expect(coveringLessons([a], whole, kind)).toEqual([a]);
  });

  it('answers the post with the first half when two halves that follow on run its weeks between them, and with nothing for one half', () => {
    const first = lesson({ id: 'first', endDate: '2026-10-04' });
    const second = lesson({ id: 'second', startDate: '2026-10-05' });
    expect(lockCoversDemand(first, whole) || lockCoversDemand(second, whole)).toBe(false);
    expect(coveringLessons([second, first], whole, kind).map((l) => l.id)).toEqual(['first']);
    expect(coveringLessons([first], whole, kind)).toEqual([]);
    expect(coveringLessons([second], whole, kind)).toEqual([]);
  });

  it('follows a chain of three, and keeps two chains apart', () => {
    const chain = (tag: string) => [
      lesson({ id: `${tag}1`, endDate: '2026-10-04' }),
      lesson({ id: `${tag}2`, startDate: '2026-10-05', endDate: '2026-12-20' }),
      lesson({ id: `${tag}3`, startDate: '2026-12-21' }),
    ];
    expect(coveringLessons(chain('a'), whole, kind)).toHaveLength(1);
    expect(coveringLessons([...chain('a'), ...chain('b')], whole, kind)).toHaveLength(2);
  });

  it('does not join across a gap, a parity, or a chain that stops short', () => {
    const first = lesson({ id: 'first', endDate: '2026-10-04' });
    expect(coveringLessons([first, lesson({ startDate: '2026-10-12' })], whole, kind)).toEqual([]);
    expect(coveringLessons([lesson({ endDate: '2026-10-04', recurrence: 'ODD_WEEKS' }), lesson({ startDate: '2026-10-05', recurrence: 'ODD_WEEKS' })], whole, kind)).toEqual([]);
    expect(coveringLessons([first, lesson({ startDate: '2026-10-05', endDate: '2027-01-10' })], whole, kind)).toEqual([]);
  });

  it('counts a lesson whose length changes from a week as the one lesson it is, with the first half\'s length (g566): as no lock it would be a whole lesson more, every week', () => {
    const first = lesson({ id: 'first', endDate: '2026-12-20', minutes: 60 });
    const shorter = lesson({ id: 'shorter', startDate: '2026-12-21', minutes: 40 });
    expect(coveringLessons([shorter, first], whole, kind).map((l) => [l.id, l.minutes])).toEqual([['first', 60]]);
    // Changed twice, and back again.
    const again = [lesson({ id: 'a', endDate: '2026-10-04' }), lesson({ id: 'b', startDate: '2026-10-05', endDate: '2026-12-20', minutes: 40 }), lesson({ id: 'c', startDate: '2026-12-21' })];
    expect(coveringLessons(again, whole, kind).map((l) => l.id)).toEqual(['a']);
  });

  it('gives two lessons cut at the same week each its own half of the same length, whatever order they are read in', () => {
    // The 40 goes on for a month only, and the 60 to the end: a 60 that took the 40\'s half would leave one of the two lessons without a chain.
    const sixty = [lesson({ id: '60a', endDate: '2026-10-04', minutes: 60 }), lesson({ id: '60b', startDate: '2026-10-05', minutes: 60 })];
    const forty = [lesson({ id: '40a', endDate: '2026-10-04', minutes: 40 }), lesson({ id: '40b', startDate: '2026-10-05', endDate: '2026-11-01', minutes: 40 })];
    for (const order of [[...sixty, ...forty], [...forty, ...sixty], [sixty[1]!, forty[1]!, forty[0]!, sixty[0]!]]) {
      expect(coveringLessons(order, whole, kind).map((l) => l.id)).toEqual(['60a']);
    }
    // With the rest of the 40\'s year in place both count.
    const rest = lesson({ id: '40c', startDate: '2026-11-02', minutes: 40 });
    expect(coveringLessons([...sixty, ...forty, rest], whole, kind).map((l) => l.id).sort()).toEqual(['40a', '60a']);
  });

  it('tries the next half when the one of the same length leads nowhere', () => {
    const first = lesson({ id: 'first', endDate: '2026-10-04', minutes: 60 });
    const stops = lesson({ id: 'stops', startDate: '2026-10-05', endDate: '2026-11-01', minutes: 60 });
    const goesOn = lesson({ id: 'goesOn', startDate: '2026-10-05', minutes: 40 });
    expect(coveringLessons([first, stops, goesOn], whole, kind).map((l) => l.id)).toEqual(['first']);
  });

  it('counts a half for one chain only, and takes no more halves than the post\'s weeks need', () => {
    const second = lesson({ id: 'second', startDate: '2026-10-05' });
    const firsts = ['a', 'b'].map((id) => lesson({ id, endDate: '2026-10-04' }));
    expect(coveringLessons([...firsts, second], whole, kind)).toHaveLength(1);
    // A post of the autumn is covered by the first half, and the spring\'s half is left to the post of the spring.
    const autumn = { recurrence: 'ALL_WEEKS' as const, startDate: day('2026-08-17'), endDate: day('2026-12-20') };
    const chain = [lesson({ id: 'h1', endDate: '2026-10-04' }), lesson({ id: 'h2', startDate: '2026-10-05', endDate: '2026-12-20' }), lesson({ id: 'v', startDate: '2026-12-21' })];
    expect(coveringLessons(chain, autumn, kind).map((l) => l.id)).toEqual(['h1']);
    expect(coveringLessons(chain, { ...autumn, startDate: day('2027-01-11'), endDate: day('2027-06-11') }, kind).map((l) => l.id)).toEqual(['v']);
  });

  it('joins halves of a post that runs a term, and does not read a lesson of the autumn as one of the spring', () => {
    const term = { recurrence: 'ALL_WEEKS' as const, startDate: day('2027-01-11'), endDate: day('2027-06-11') };
    expect(coveringLessons([lesson({ endDate: '2027-03-01' }), lesson({ startDate: '2027-03-02' })], term, kind)).toHaveLength(1);
    expect(coveringLessons([lesson({ startDate: '2026-08-17', endDate: '2026-12-19' })], term, kind)).toEqual([]);
  });

  it('does not change the list it is handed', () => {
    const list = [lesson({ id: 'b', startDate: '2026-10-05' }), lesson({ id: 'a', endDate: '2026-10-04' })];
    coveringLessons(list, whole, kind);
    expect(list.map((l) => l.id)).toEqual(['b', 'a']);
  });
});
