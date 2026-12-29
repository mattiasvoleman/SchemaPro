import { answeringTogether, releaseKeptReason, type BoardLesson, type PostWeeks, type ReleaseKeptRow } from './fill-release-kept';

const row = (over: Partial<ReleaseKeptRow> = {}): ReleaseKeptRow => ({ isParked: false, fromPlacement: false, exemptFrom: [], extraGroups: [], participants: [], answersWithOthers: false, ...over });

describe('what Lås upp leaves with the school (E13 a), as the list that offers it reads it (E20)', () => {
  it('hands over a lesson that has none of the five', () => {
    expect(releaseKeptReason(row())).toBeNull();
  });

  it.each([
    ['PARKED', { isParked: true }],
    ['FROM_PLACEMENT', { fromPlacement: true }],
    ['EXEMPT', { exemptFrom: ['LUNCH'] }],
    ['OTHERS', { extraGroups: [{}] }],
    ['OTHERS', { participants: [{}] }],
    ['CUT', { answersWithOthers: true }],
  ] as const)('leaves %s with the school', (reason, over) => {
    expect(releaseKeptReason(row(over))).toBe(reason);
  });

  it('names the first that holds, in the order the write has always named them', () => {
    expect(releaseKeptReason(row({ isParked: true, fromPlacement: true, exemptFrom: ['x'], extraGroups: [{}] }))).toBe('PARKED');
    expect(releaseKeptReason(row({ fromPlacement: true, exemptFrom: ['x'], extraGroups: [{}] }))).toBe('FROM_PLACEMENT');
    expect(releaseKeptReason(row({ exemptFrom: ['x'], extraGroups: [{}] }))).toBe('EXEMPT');
    expect(releaseKeptReason(row({ participants: [{}], answersWithOthers: true }))).toBe('OTHERS');
  });
});

describe('answeringTogether: the lessons that answer their post only between them, as Generera counts its locks', () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
  const clock = (hour: number, minute = 0) => new Date(Date.UTC(1970, 0, 1, hour, minute));
  const lesson = (id: string, over: Partial<BoardLesson> = {}): BoardLesson => ({
    id,
    studentGroupId: '7A',
    subjectId: 'ma',
    teacherId: 't1',
    startTime: clock(8),
    endTime: clock(9),
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    isGenerated: false,
    isLocked: true,
    fromPlacement: false,
    extraGroups: [],
    participants: [],
    ...over,
  });
  // Two lessons laid for a term each, with no band between them.
  const autumn = (over: Partial<BoardLesson> = {}) => lesson('autumn', { endDate: day('2026-12-20'), ...over });
  const spring = (over: Partial<BoardLesson> = {}) => lesson('spring', { startDate: day('2026-12-21'), ...over });
  const post = (over: Partial<PostWeeks> = {}): PostWeeks => ({ studentGroupId: '7A', subjectId: 'ma', recurrence: 'ALL_WEEKS', startDate: null, endDate: null, ...over });
  const together = (lessons: BoardLesson[], posts: PostWeeks[] = [post()]) => [...answeringTogether(lessons, posts)].sort();

  it('are the two terms of a post, also with another teacher, another length and another hour from the second', () => {
    expect(together([autumn(), spring()])).toEqual(['autumn', 'spring']);
    expect(together([autumn(), spring({ teacherId: 't2', startTime: clock(13), endTime: clock(13, 40) })])).toEqual(['autumn', 'spring']);
  });

  it('are not a lesson that runs the post’s weeks alone, beside them or by itself', () => {
    expect(together([lesson('whole')])).toEqual([]);
    expect(together([lesson('whole'), autumn(), spring()])).toEqual(['autumn', 'spring']);
  });

  it('are none when the other half is on the tray, removed, or a removed middle leaves a gap', () => {
    expect(together([autumn(), spring({ isParked: true })])).toEqual([]);
    expect(together([autumn({ isParked: true }), spring()])).toEqual([]);
    expect(together([autumn()])).toEqual([]);
    expect(together([autumn(), spring({ startDate: day('2027-02-01') })])).toEqual([]);
  });

  it('count only what Generera keeps: the machine’s unlocked half is deleted by the next run and completes nothing', () => {
    expect(together([autumn({ isGenerated: true, isLocked: false }), spring()])).toEqual([]);
    // Locked, the machine's lesson is kept; so is one with a second class, whatever its flags.
    expect(together([autumn({ isGenerated: true }), spring()])).toEqual(['autumn', 'spring']);
    expect(together([autumn({ isGenerated: true, isLocked: false, extraGroups: [{ studentGroupId: '7C' }] }), spring()])).toEqual(['autumn', 'spring']);
  });

  it('are judged against the post’s own weeks: its period, its recurrence, and no other class’s or subject’s lesson completes a chain', () => {
    const period = post({ startDate: day('2026-12-01'), endDate: day('2027-01-31') });
    expect(together([autumn({ startDate: day('2026-12-01') }), spring({ endDate: day('2027-01-31') })], [period])).toEqual(['autumn', 'spring']);
    // Each half alone runs all of a period that lies inside it.
    expect(together([autumn(), spring()], [post({ startDate: day('2027-01-11') })])).toEqual([]);
    expect(together([autumn({ recurrence: 'ODD_WEEKS' }), spring({ recurrence: 'ODD_WEEKS' })])).toEqual([]);
    expect(together([autumn({ recurrence: 'ODD_WEEKS' }), spring({ recurrence: 'ODD_WEEKS' })], [post({ recurrence: 'ODD_WEEKS' })])).toEqual(['autumn', 'spring']);
    expect(together([autumn(), spring({ studentGroupId: '7B' })])).toEqual([]);
    expect(together([autumn(), spring({ subjectId: 'sv' })])).toEqual([]);
    expect(together([autumn(), spring()], [])).toEqual([]);
  });

  it('counts a samläst lesson as one of each class’s post (lesson-posts.ts)', () => {
    const autumnOfTwo = autumn({ extraGroups: [{ studentGroupId: '7B' }] });
    expect(together([autumnOfTwo, spring()])).toEqual(['autumn', 'spring']);
    // 7B’s own spring lesson and the autumn one it is samläst in run 7B’s weeks between them; 7A has no other half.
    expect(together([autumnOfTwo, spring({ studentGroupId: '7B' })], [post({ studentGroupId: '7B' })])).toEqual(['autumn', 'spring']);
    expect(together([autumnOfTwo, spring({ studentGroupId: '7B' })])).toEqual([]);
  });
});
