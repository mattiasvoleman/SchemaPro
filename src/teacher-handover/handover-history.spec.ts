import { fitShares, HandoverHistory, loadBoundary, splitAtHandovers, type HandoverEntry, type PostNow } from './handover-history';

const A = 'teacher-a';
const B = 'teacher-b';
const C = 'teacher-c';
const S = 'teacher-s';

const entry = (over: Partial<HandoverEntry> = {}): HandoverEntry => ({
  requirementId: 'post-1',
  fromDate: '2027-02-01',
  fromTeacherId: A,
  toTeacherId: B,
  beforeTeacherId: A,
  beforeCoTeacherId: null,
  beforeShares: [],
  ...over,
});

const post = (over: Partial<PostNow> = {}): PostNow => ({
  id: 'post-1',
  studentGroupId: 'g',
  subjectId: 's',
  teacherId: B,
  coTeacherId: null,
  ...over,
});

const lesson = (over: Record<string, unknown> = {}) => ({
  studentGroupId: 'g',
  subjectId: 's',
  teacherId: A,
  coTeacherId: null as string | null,
  dayOfWeek: 2,
  endDate: '2027-01-31' as string | null,
  ...over,
});

describe('loadBoundary: the Monday the standardvecka splits at', () => {
  // 2027-02-01 is a Monday.
  it.each([
    ['2027-02-01', '2027-02-01'],
    ['2027-02-02', '2027-02-01'],
    ['2027-02-03', '2027-02-01'],
    ['2027-02-04', '2027-02-08'],
    ['2027-02-07', '2027-02-08'],
  ])('%s splits at %s', (date, monday) => {
    expect(loadBoundary(date)).toBe(monday);
  });
});

describe('fitShares: saved shares on the post as it is now', () => {
  const uniform = { lessonsPerWeek: 3, minutesPerLesson: 60 };

  it('keeps what fits, unchanged', () => {
    expect(fitShares(uniform, [{ teacherId: S, lessons: 1, minutes: 60 }])).toEqual([{ teacherId: S, lessons: 1, minutes: 60 }]);
  });

  it('leaves the lead one lesson when the post got fewer', () => {
    expect(fitShares({ lessonsPerWeek: 2, minutesPerLesson: 60 }, [{ teacherId: S, lessons: 2, minutes: 60 }])).toEqual([
      { teacherId: S, lessons: 1, minutes: 60 },
    ]);
    expect(fitShares({ lessonsPerWeek: 1, minutesPerLesson: 60 }, [{ teacherId: S, lessons: 1, minutes: 60 }])).toEqual([]);
  });

  it('drops a length the post has no more', () => {
    expect(fitShares(uniform, [{ teacherId: S, lessons: 1, minutes: 80 }])).toEqual([]);
  });

  it('takes no more of a length than the post has, share by share', () => {
    const mixed = { lessonsPerWeek: 3, minutesPerLesson: 80, lessonLengths: [80, 40, 40] };
    expect(
      fitShares(mixed, [
        { teacherId: S, lessons: 2, minutes: 40 },
        { teacherId: C, lessons: 1, minutes: 40 },
      ]),
    ).toEqual([{ teacherId: S, lessons: 2, minutes: 40 }]);
  });
});

describe('splitAtHandovers: the post in the parts it was held in', () => {
  const row = {
    id: 'post-1',
    teacherId: C as string | null,
    coTeacherId: null as string | null,
    lessonsPerWeek: 3,
    minutesPerLesson: 60,
    startDate: null as string | null,
    endDate: null as string | null,
  };

  it('is the row itself without history', () => {
    const { current, past } = splitAtHandovers(row, []);
    expect(current).toBe(row);
    expect(past).toEqual([]);
  });

  it('ends the earlier teacher the day before the Monday and starts the post there', () => {
    const { current, past } = splitAtHandovers(row, [entry({ toTeacherId: C })]);
    expect(past).toEqual([{ ...row, teacherId: A, startDate: null, endDate: '2027-01-31', partOfWholeYear: true }]);
    expect(current).toEqual({ ...row, startDate: '2027-02-01', handoverFrom: '2027-02-01', partOfWholeYear: true });
  });

  it('gives one part a handover, in a chain', () => {
    const { current, past } = splitAtHandovers(row, [
      entry(),
      entry({ fromDate: '2027-04-06', fromTeacherId: B, toTeacherId: C, beforeTeacherId: B }),
    ]);
    expect(past.map((part) => [part.teacherId, part.startDate, part.endDate])).toEqual([
      [A, null, '2027-01-31'],
      [B, '2027-02-01', '2027-04-04'],
    ]);
    expect(current.startDate).toBe('2027-04-05');
  });

  it('gives a second handover on the same date no days', () => {
    const { current, past } = splitAtHandovers(row, [entry(), entry({ fromTeacherId: B, toTeacherId: C, beforeTeacherId: B })]);
    expect(past.map((part) => part.teacherId)).toEqual([A]);
    expect(current.startDate).toBe('2027-02-01');
  });

  it('keeps the post’s own window around the parts', () => {
    const autumn = { ...row, startDate: '2026-08-17', endDate: '2026-12-18' };
    const after = splitAtHandovers(autumn, [entry()]);
    // Over before the date: the earlier teacher has all of it.
    expect(after.past).toEqual([{ ...autumn, teacherId: A }]);
    expect(after.current.startDate).toBe('2027-02-01');
    // The successor has no day of it: no current part.
    expect(after.current.noDays).toBe(true);
    const spring = { ...row, startDate: '2027-03-01', endDate: '2027-06-11' };
    const before = splitAtHandovers(spring, [entry()]);
    // Not yet begun at the date: nothing before it.
    expect(before.past).toEqual([]);
    expect(before.current.startDate).toBe('2027-03-01');
    expect(before.current.noDays).toBeUndefined();
  });

  it('carries the shares of the earlier version, fitted', () => {
    const shared = { ...row, shares: [{ teacherId: S, lessons: 1, minutes: 60 }] };
    const { past } = splitAtHandovers(shared, [entry({ beforeShares: [{ teacherId: S, lessons: 5, minutes: 60 }] })]);
    expect(past[0]!.shares).toEqual([{ teacherId: S, lessons: 2, minutes: 60 }]);
  });
});

describe('HandoverHistory.seenAsNow: a half before the date is the successor’s place', () => {
  const history = new HandoverHistory([post()], [entry()]);

  it('reads the leaving lead as the lead now, on a lesson that ends before the date', () => {
    expect(history.seenAsNow(lesson())).toEqual(lesson({ teacherId: B }));
  });

  it('leaves a lesson that runs on to the date, or has no end, as it is', () => {
    const running = lesson({ endDate: '2027-06-11' });
    const open = lesson({ endDate: null });
    expect(history.seenAsNow(running)).toBe(running);
    expect(history.seenAsNow(open)).toBe(open);
  });

  it('takes the cut of the lesson’s own weekday', () => {
    // Handover on a Wednesday: a Monday lesson is cut at the next week's Monday, a Friday one at this week's.
    const wednesday = new HandoverHistory([post()], [entry({ fromDate: '2027-02-03' })]);
    expect(wednesday.seenAsNow(lesson({ dayOfWeek: 1, endDate: '2027-02-07' })).teacherId).toBe(B);
    expect(wednesday.seenAsNow(lesson({ dayOfWeek: 5, endDate: '2027-02-07' })).teacherId).toBe(A);
  });

  it('accepts the database’s Date for the last day', () => {
    expect(history.seenAsNow(lesson({ endDate: new Date('2027-01-31T00:00:00Z') })).teacherId).toBe(B);
  });

  it('does not touch another post, another class or a school without history', () => {
    const other = lesson({ studentGroupId: 'h' });
    expect(history.seenAsNow(other)).toBe(other);
    const plain = lesson();
    expect(HandoverHistory.NONE.seenAsNow(plain)).toBe(plain);
    expect(HandoverHistory.NONE.isEmpty).toBe(true);
    expect(history.isEmpty).toBe(false);
  });

  it('reads the leaving co-teacher as the co-teacher now', () => {
    const co = new HandoverHistory(
      [post({ teacherId: C, coTeacherId: B })],
      [entry({ beforeTeacherId: C, beforeCoTeacherId: A })],
    );
    expect(co.seenAsNow(lesson({ teacherId: C, coTeacherId: A }))).toEqual(lesson({ teacherId: C, coTeacherId: B }));
  });

  it('gives the successor who stood as co-teacher one place when they become lead', () => {
    const became = new HandoverHistory([post({ teacherId: B, coTeacherId: null })], [entry({ beforeCoTeacherId: B })]);
    expect(became.seenAsNow(lesson({ coTeacherId: B }))).toEqual(lesson({ teacherId: B, coTeacherId: null }));
  });

  it('follows a share holder through the handovers from the half’s own on', () => {
    const chain = new HandoverHistory(
      [post({ teacherId: S })],
      [
        entry({ beforeTeacherId: S, beforeShares: [{ teacherId: A, lessons: 1, minutes: 60 }] }),
        entry({ fromDate: '2027-04-05', fromTeacherId: B, toTeacherId: C, beforeTeacherId: S, beforeShares: [{ teacherId: B, lessons: 1, minutes: 60 }] }),
      ],
    );
    expect(chain.seenAsNow(lesson({ teacherId: A })).teacherId).toBe(C);
    // The half between the dates is B's.
    expect(chain.seenAsNow(lesson({ teacherId: B, endDate: '2027-04-04' })).teacherId).toBe(C);
  });

  it('reads a change by hand after the handover as applying from the last date', () => {
    const changed = new HandoverHistory([post({ teacherId: C })], [entry()]);
    expect(changed.seenAsNow(lesson()).teacherId).toBe(C);
    // Somebody who was not on the earlier version stays themselves.
    expect(changed.seenAsNow(lesson({ teacherId: S })).teacherId).toBe(S);
  });
});

describe('the edges of the history (V2b1)', () => {
  it('leaves a lesson whose last day is the Monday of the cut as it is: it runs into the successor’s weeks', () => {
    const history = new HandoverHistory([post()], [entry()]);
    const onTheDay = lesson({ dayOfWeek: 1, endDate: '2027-02-01' });
    expect(history.seenAsNow(onTheDay)).toBe(onTheDay);
  });

  it('gives a teacher one place when the half’s co-teacher reads as the same person as its lead', () => {
    const history = new HandoverHistory([post({ teacherId: B, coTeacherId: B })], [entry({ beforeCoTeacherId: C })]);
    expect(history.seenAsNow(lesson({ coTeacherId: C }))).toEqual(lesson({ teacherId: B, coTeacherId: null }));
  });

  it('counts no handover ahead on a post that ends before its date', () => {
    const of = (endDate: string | Date | null) => new HandoverHistory([post({ endDate })], [entry()]).upcoming('2027-01-04');
    expect(of('2027-01-29')).toEqual([]);
    expect(of(new Date('2027-01-29T00:00:00.000Z'))).toEqual([]);
    // The date itself is the successor's: a post that runs on to it changes teacher.
    expect(of(entry().fromDate)).toHaveLength(1);
    expect(of(null)).toHaveLength(1);
  });

  it('counts a handover as ahead until its date, not on it', () => {
    const history = new HandoverHistory([post()], [entry()]);
    expect(history.upcoming('2027-01-31')).toHaveLength(1);
    expect(history.upcoming('2027-02-01')).toEqual([]);
  });
});
