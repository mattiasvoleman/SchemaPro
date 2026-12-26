import { createTxMock } from '../../test/utils/prisma-mock';
import * as rooms from '../optimization/room-eligibility';
import { readLoadInput } from '../staffing/load-input';
import { mergeRequirement } from '../staffing/staffing-enforcement';
import { slotPercentOf } from '../staffing/scheduled-load';
import { buildTeacherLoadReport, countedMinutesByTeacher, type LoadInput, type LoadRequirement } from '../staffing/teacher-load';
import * as projected from '../year-rollover/projected-rosters';
import { splitAtHandovers, type HandoverEntry } from './handover-history';

/*
 * The load of a post a handover split at a date (V2b): the report, the counted minutes and the slot percentages over `requirements` and `pastRequirements`,
 * as readLoadInput hands them on. The year's weeks are shared between the two teachers, and the whole is what the post was before the split.
 */

const YEAR = { startDate: '2026-08-17', endDate: '2027-06-11' };
const A = 'teacher-a';
const B = 'teacher-b';
const CO = 'teacher-co';

const post = (over: Partial<LoadRequirement> = {}): LoadRequirement => ({
  id: 'post-1',
  subjectId: 'ma',
  subjectName: 'Matematik',
  studentGroupId: '7a',
  groupName: '7A',
  teacherId: B,
  coTeacherId: null,
  lessonsPerWeek: 3,
  minutesPerLesson: 60,
  lessonLengths: [],
  teacherLoadPercent: 100,
  coTeacherLoadPercent: 100,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  gradeSpan: { min: 7, max: 7 },
  ...over,
});

const handover: HandoverEntry = {
  requirementId: 'post-1',
  fromDate: '2027-01-11',
  fromTeacherId: A,
  toTeacherId: B,
  beforeTeacherId: A,
  beforeCoTeacherId: null,
  beforeShares: [],
};

const input = (requirements: LoadRequirement[], pastRequirements?: LoadRequirement[]): LoadInput => ({
  year: YEAR,
  policy: null,
  employments: [],
  requirements,
  ...(pastRequirements ? { pastRequirements } : {}),
  qualifications: [{ userId: 'nobody', subjectId: 'ma', minGradeLevel: 1, maxGradeLevel: 9, kind: 'BEHORIG' as never, validFrom: null, validTo: null }],
  closures: [{ startDate: '2026-12-21', endDate: '2027-01-08', minGradeLevel: null, maxGradeLevel: null }],
  duties: [],
});

const split = (row: LoadRequirement, entry: HandoverEntry = handover) => {
  const { current, past } = splitAtHandovers(row, [entry]);
  return input([current], past);
};

const whole = buildTeacherLoadReport(input([post({ teacherId: A })]));

describe('a handed-over post in the load report', () => {
  const report = buildTeacherLoadReport(split(post()));
  const teacher = (id: string) => report.teachers.find((row) => row.userId === id)!;

  it('shares the year between the two, and the two are the whole', () => {
    const [a, b] = [teacher(A), teacher(B)];
    expect(a.assignedMinutesPerWeek).toBeGreaterThan(0);
    expect(b.assignedMinutesPerWeek).toBeGreaterThan(0);
    // Rounded one by one: within a minute of the post.
    expect(Math.abs(a.assignedMinutesPerWeek + b.assignedMinutesPerWeek - whole.teachers[0]!.assignedMinutesPerWeek)).toBeLessThanOrEqual(1);
    expect(a.annual.assignedHoursPerYear + b.annual.assignedHoursPerYear).toBeCloseTo(whole.teachers[0]!.annual.assignedHoursPerYear, 1);
  });

  it('names the earlier teacher up to the day before the Monday and the successor from it', () => {
    expect(teacher(A).assignments).toEqual([expect.objectContaining({ requirementId: 'post-1', startDate: null, endDate: '2027-01-10' })]);
    expect(teacher(B).assignments).toEqual([expect.objectContaining({ requirementId: 'post-1', startDate: '2027-01-11', endDate: null })]);
  });

  it('counts the same minutes in countedMinutesByTeacher', () => {
    const counted = countedMinutesByTeacher(split(post()));
    const all = countedMinutesByTeacher(input([post({ teacherId: A })]));
    expect(counted.get(A)! + counted.get(B)!).toBeCloseTo(all.get(A)!, 6);
  });

  it('gives a co-teacher who did not change one line over the whole year', () => {
    const rows = split(post({ coTeacherId: CO }), { ...handover, beforeCoTeacherId: CO });
    const co = buildTeacherLoadReport(rows).teachers.find((row) => row.userId === CO)!;
    expect(co.requirementCount).toBe(1);
    expect(co.assignments).toEqual([expect.objectContaining({ role: 'CO_TEACHER', startDate: null, endDate: null })]);
    expect(Math.abs(co.assignedMinutesPerWeek - whole.teachers[0]!.assignedMinutesPerWeek)).toBeLessThanOrEqual(1);
  });

  it('applies a teacher set on the post by hand from the date, also when it was set before the date arrived', () => {
    // The post carries no time for its change: what the post says is what holds from the last handover's date.
    const { current, past } = splitAtHandovers(post({ teacherId: 'teacher-c' }), [handover]);
    expect([current.teacherId, current.startDate]).toEqual(['teacher-c', '2027-01-11']);
    expect(past.map((row) => [row.teacherId, row.endDate])).toEqual([[A, '2027-01-10']]);
  });

  it('wants no teacher for weeks nobody taught before the date', () => {
    const rows = split(post(), { ...handover, beforeTeacherId: null });
    expect(buildTeacherLoadReport(rows).unstaffedRequirements).toEqual([]);
  });

  it('lists an unqualified teacher once, for the post', () => {
    const rows = split(post({ coTeacherId: CO }), { ...handover, beforeCoTeacherId: CO });
    const listed = buildTeacherLoadReport(rows).unqualifiedAssignments.filter((row) => row.userId === CO);
    expect(listed).toHaveLength(1);
  });
});

describe('a write on a split post', () => {
  const current = splitAtHandovers(post(), [handover]).current;
  const base = { id: 'post-1', subjectId: 'ma', subjectName: 'Matematik', studentGroupId: '7a', groupName: '7A', gradeSpan: null, loadWeight: undefined };

  it('keeps the date when a patch sets the post’s start earlier', () => {
    expect(mergeRequirement(current, base, { startDate: '2026-08-17' }).startDate).toBe('2027-01-11');
    expect(mergeRequirement(current, base, { startDate: null }).startDate).toBe('2027-01-11');
    expect(mergeRequirement(current, base, { teacherId: CO }).startDate).toBe('2027-01-11');
  });

  it('keeps a later start as written', () => {
    expect(mergeRequirement(current, base, { startDate: '2027-02-01' }).startDate).toBe('2027-02-01');
  });
});

describe('the percentage of a lesson’s teacher on a split post', () => {
  const rows = [
    { id: 'post-1', studentGroupId: '7a', subjectId: 'ma', teacherId: B, coTeacherId: CO, teacherLoadPercent: 100, coTeacherLoadPercent: 50 },
    { id: 'post-1', studentGroupId: '7a', subjectId: 'ma', teacherId: A, coTeacherId: CO, teacherLoadPercent: 100, coTeacherLoadPercent: 50 },
  ];

  it('charges the earlier teacher by the earlier version, and a teacher in both once', () => {
    expect(slotPercentOf(['7a'], 'ma', 'LEAD', A, rows)).toBe(100);
    expect(slotPercentOf(['7a'], 'ma', 'ASSISTANT', CO, rows)).toBe(50);
  });
});

describe('the split of a handed-over post keeps the year’s total (V2b1)', () => {
  // A lov of three weeks, 2026-12-21 to 2027-01-08: a date inside it, a date on a Monday, a Thursday and the first day after it.
  const dates = ['2026-12-23', '2026-12-28', '2027-01-07', '2027-01-11', '2027-03-04'];
  const recurrences = ['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const;

  it.each(recurrences.flatMap((recurrence) => dates.map((fromDate) => [recurrence, fromDate] as const)))(
    'counts for a post of %s weeks handed over on %s what the whole year counted for one teacher',
    (recurrence, fromDate) => {
      const counted = countedMinutesByTeacher(split(post({ recurrence }), { ...handover, fromDate }));
      const whole = countedMinutesByTeacher(input([post({ teacherId: A, recurrence })]));
      expect((counted.get(A) ?? 0) + (counted.get(B) ?? 0)).toBeCloseTo(whole.get(A)!, 6);
      expect(counted.get(B)!).toBeGreaterThan(0);
    },
  );
});

describe('a handover’s date outside the läsår, as it is when the year’s dates were changed after it (V2b1)', () => {
  const minutes = (fromDate: string) => {
    const counted = countedMinutesByTeacher(split(post(), { ...handover, fromDate }));
    return [Math.round(counted.get(A) ?? 0), Math.round(counted.get(B) ?? 0)];
  };
  const whole = Math.round(countedMinutesByTeacher(input([post({ teacherId: A })])).get(A)!);

  it('charges the successor the whole year when the date is before it, and the earlier teacher when it is after', () => {
    expect(minutes('2026-06-01')).toEqual([0, whole]);
    expect(minutes('2027-08-02')).toEqual([whole, 0]);
  });
});

describe('readLoadInput on a handed-over post (a DATED reader)', () => {
  const YEAR_ID = '99999999-9999-4999-8999-999999999999';
  const stored = (handoverPosts: number) => ({
    id: 'post-1',
    subjectId: 'ma',
    studentGroupId: '7a',
    teacherId: B,
    coTeacherId: null,
    lessonsPerWeek: 3,
    minutesPerLesson: 60,
    lessonLengths: [],
    teacherLoadPercent: 100,
    coTeacherLoadPercent: 100,
    recurrence: 'ALL_WEEKS',
    startDate: null,
    endDate: null,
    subject: { name: 'Matematik' },
    studentGroup: { name: '7A', gradeLevel: 7 },
    _count: { handoverPosts },
    shares: [],
  });

  beforeEach(() => {
    jest.spyOn(projected, 'rostersOfYear').mockResolvedValue({} as never);
    jest.spyOn(rooms, 'loadRosters').mockResolvedValue({} as never);
    jest.spyOn(rooms, 'gradeSpanOf').mockReturnValue({ min: 7, max: 7 });
  });
  afterEach(() => jest.restoreAllMocks());

  const read = async (handoverPosts: number) => {
    const tx = createTxMock();
    tx['academicYear']!['findUnique']!.mockResolvedValue({ startDate: new Date('2026-08-17'), endDate: new Date('2027-06-11'), isActive: true, predecessorId: null, gradeNumbering: 'NIOARIG', _count: { supervisionShifts: 0 } });
    tx['teachingRequirement']!['findMany']!.mockResolvedValue([stored(handoverPosts)]);
    tx['teacherHandoverPost']!['findMany']!.mockResolvedValue([{ requirementId: 'post-1', fromDate: new Date('2027-01-11'), fromTeacherId: A, toTeacherId: B, beforeTeacherId: A, beforeCoTeacherId: null, shares: [] }]);
    return (await readLoadInput(tx as never, { role: 'SCHOOL_ADMIN' } as never, YEAR_ID, 'school-1'))!.input;
  };

  it('splits the post with a row and leaves it whole without one', async () => {
    const without = await read(0);
    expect(without.requirements).toEqual([expect.objectContaining({ teacherId: B, startDate: null, endDate: null })]);
    expect(without.pastRequirements).toBeUndefined();

    const withRow = await read(1);
    expect(withRow.requirements).toEqual([expect.objectContaining({ teacherId: B, startDate: '2027-01-11' })]);
    expect(withRow.pastRequirements).toEqual([expect.objectContaining({ teacherId: A, endDate: '2027-01-10' })]);
  });
});
