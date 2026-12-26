import { mergeRequirement } from '../staffing/staffing-enforcement';
import { slotPercentOf } from '../staffing/scheduled-load';
import { buildTeacherLoadReport, countedMinutesByTeacher, type LoadInput, type LoadRequirement } from '../staffing/teacher-load';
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
