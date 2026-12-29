import * as assignmentScope from '../staffing/assignment-scope';
import { STAFF_TEACHER_NOT_QUALIFIED, type CheckPolicy } from '../staffing/staffing-checks';
import { DEFAULT_LOAD_POLICY, everyRequirement, type LoadEmployment, type LoadInput, type LoadRequirement } from '../staffing/teacher-load';
import { fromDateInput, handoverInput, judgeHandover, loadFigureOf, splitYearInput, type HandoverDutyRow, type HandoverShiftRow } from './handover-load';

const year = { startDate: '2026-08-17', endDate: '2027-06-11' };
const FROM = 'from';
const TO = 'to';
const OTHER = 'other';

const post = (id: string, teacherId: string | null, over: Partial<LoadRequirement> = {}): LoadRequirement => ({
  id,
  subjectId: 'maths',
  subjectName: 'Matematik',
  studentGroupId: `group-${id}`,
  groupName: `7${id}`,
  teacherId,
  coTeacherId: null,
  lessonsPerWeek: 5,
  minutesPerLesson: 60,
  teacherLoadPercent: 100,
  coTeacherLoadPercent: 100,
  recurrence: 'ALL_WEEKS',
  startDate: null,
  endDate: null,
  gradeSpan: { min: 7, max: 7 },
  ...over,
});

const employment = (userId: string, over: Partial<LoadEmployment> = {}): LoadEmployment => ({
  userId,
  employmentPercent: 100,
  reductionPercent: 0,
  contractKind: 'FERIE',
  teachingTargetMinutesPerWeek: 600,
  signature: null,
  ...over,
});

const input = (over: Partial<LoadInput> = {}): LoadInput => ({
  year,
  policy: { ...DEFAULT_LOAD_POLICY, fullTimeTeachingMinutesPerWeek: 600, overAllocationTolerancePercent: 0 },
  employments: [employment(FROM), employment(TO)],
  requirements: [post('a', FROM), post('b', FROM), post('c', TO)],
  qualifications: [],
  closures: [],
  duties: [],
  inactiveUserIds: [],
  ...over,
});

const args = (over: Partial<Parameters<typeof handoverInput>[0]> = {}): Parameters<typeof handoverInput>[0] => ({
  input: input(),
  fromId: FROM,
  toId: TO,
  requirementIds: new Set(['a', 'b']),
  duties: [],
  dutyIds: new Set(),
  shifts: [],
  shiftIds: new Set(),
  inactiveFrom: new Map(),
  fromDate: '2027-01-11',
  ...over,
});

const duty = (id: string, userId: string, over: Partial<HandoverDutyRow> = {}): HandoverDutyRow => ({
  id,
  userId,
  kind: 'MENTORSKAP',
  minutesPerWeek: 60,
  countsAsTeaching: true,
  validFrom: null,
  validTo: null,
  ...over,
});

const shift = (id: string, userId: string, over: Partial<HandoverShiftRow> = {}): HandoverShiftRow => ({
  id,
  userId,
  start: 720,
  end: 750,
  validFrom: null,
  validTo: null,
  countsAsTeaching: true,
  ...over,
});

const policy: CheckPolicy = {
  qualificationMode: 'WARN',
  overAllocationMode: 'REFUSE',
  overAllocationTolerancePercent: 0,
  fullTimeTeachingMinutesPerWeek: 600,
  assignmentScopeMode: 'OFF',
  showsPeriods: true,
};

describe('the year after a handover', () => {
  it('gives the successor the chosen posts and leaves the others', () => {
    const after = handoverInput(args({ requirementIds: new Set(['a']) }));
    expect(after.requirements.map((row) => row.teacherId)).toEqual([TO, FROM, TO]);
  });

  it('hands an uppdrag over by its dates, and keeps everybody else’s', () => {
    const after = handoverInput(
      args({
        duties: [duty('d1', FROM), duty('d2', FROM, { validFrom: '2027-02-01' }), duty('d3', FROM, { validTo: '2026-12-01' }), duty('d4', TO), duty('d5', FROM)],
        dutyIds: new Set(['d1', 'd2', 'd3']),
        input: input({ duties: [{ userId: OTHER, minutesPerWeek: 1, countsAsTeaching: false }, { userId: FROM, minutesPerWeek: 2, countsAsTeaching: false }] }),
      }),
    );
    expect(after.duties.map((row) => [row.userId, row.validFrom ?? null, row.validTo ?? null])).toEqual([
      [OTHER, null, null],
      [FROM, null, '2027-01-10'],
      [TO, '2027-01-11', null],
      [TO, '2027-02-01', null],
      [FROM, null, '2026-12-01'],
      [TO, null, null],
      [FROM, null, null],
    ]);
  });

  it('hands a pass over, and charges a deactivated teacher’s own pieces only until they left', () => {
    const after = handoverInput(
      args({
        shifts: [shift('s1', FROM), shift('s2', FROM)],
        shiftIds: new Set(['s1']),
        inactiveFrom: new Map([[FROM, '2027-01-04']]),
      }),
    );
    // Passes as uppdrag: s1 before the date (until the day before the teacher left), s1 from the date (the successor, not charged to the leaver's day), s2 the leaver's own.
    expect(after.duties.map((row) => [row.userId, row.validFrom ?? null, row.validTo ?? null])).toEqual([
      [FROM, null, '2027-01-03'],
      [TO, '2027-01-11', null],
      [FROM, null, '2027-01-03'],
    ]);
    expect(after.duties.every((row) => row.weekdayPass)).toBe(true);
  });
});

describe('the figure of a teacher', () => {
  it('is the standardvecka against the post’s target', () => {
    expect(loadFigureOf(input(), FROM, true)).toEqual({ minutes: 600, target: 600, status: 'OK' });
    expect(loadFigureOf(handoverInput(args()), TO, true)).toEqual({ minutes: 900, target: 600, status: 'OVER' });
  });

  it('is nothing to measure without a tjänst', () => {
    expect(loadFigureOf(input({ employments: [], policy: null }), OTHER, true)).toEqual({ minutes: 0, target: null, status: 'NO_TARGET' });
  });

  // The successor works 100 % in the autumn and 0 % from 11 January would be another school's story; here the autumn is the small one: 25 % until the date, then 100 %.
  const changing = employment(TO, {
    periods: [{ validFrom: '2026-08-17', validTo: '2027-01-10', employmentPercent: 25, reductionPercent: 0, teachingTargetMinutesPerWeek: 150 }],
  });

  it('answers for the worst stretch of a post that changes, and for the year from the date reads only what lies after it', () => {
    const after = handoverInput(args({ input: input({ employments: [employment(FROM), changing] }), requirementIds: new Set(['a']) }));
    const whole = loadFigureOf(after, TO, true);
    expect(whole).toEqual({ minutes: 600, target: 150, status: 'OVER' });
    expect(loadFigureOf(fromDateInput(after, '2027-01-11'), TO, true)).toEqual({ minutes: 600, target: 600, status: 'OK' });
  });

  it('gives a reader without the periods the matrix’s row: the standardvecka, the weighted target and the worst verdict', () => {
    const after = handoverInput(args({ input: input({ employments: [employment(FROM), changing] }), requirementIds: new Set(['a']) }));
    const hidden = loadFigureOf(after, TO, false);
    expect(hidden.minutes).toBe(600);
    expect(hidden.status).toBe('OVER');
    expect(hidden.target).toBeGreaterThan(150);
    expect(hidden.target).toBeLessThan(600);
  });
});

describe('what the handover is told', () => {
  const after = handoverInput(args());

  it('says the successor is over, once, for every post they gain', () => {
    const findings = judgeHandover({ before: input(), after, toId: TO, requirementIds: new Set(['a', 'b']), policy });
    const over = findings.filter((finding) => finding.code.startsWith('STAFF_TEACHER_OVER_TARGET'));
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({ mode: 'REFUSE', userId: TO, requirementIds: ['a', 'b'] });
  });

  it('says each post whose subject the successor has no behörighet in, in the role they gain', () => {
    // A school with no behörighet registered at all is never told this; one other teacher has one.
    const registered = { qualifications: [{ userId: OTHER, subjectId: 'maths', minGradeLevel: 7, maxGradeLevel: 9, kind: 'LEGITIMATION' as const, validFrom: null, validTo: null }] };
    const findings = judgeHandover({ before: input(registered), after: handoverInput(args({ input: input(registered) })), toId: TO, requirementIds: new Set(['a', 'b']), policy: { ...policy, overAllocationMode: 'OFF' } });
    expect(findings.map((finding) => [finding.code, finding.requirementIds])).toEqual([
      [STAFF_TEACHER_NOT_QUALIFIED, ['a']],
      [STAFF_TEACHER_NOT_QUALIFIED, ['b']],
    ]);
    const asCo = input({ ...registered, requirements: [post('a', OTHER, { coTeacherId: FROM })] });
    const coFindings = judgeHandover({ before: asCo, after: handoverInput(args({ input: asCo, requirementIds: new Set(['a']) })), toId: TO, requirementIds: new Set(['a']), policy: { ...policy, overAllocationMode: 'OFF' } });
    expect(coFindings[0]!.params).toMatchObject({ role: 'CO_TEACHER' });
  });

  it('asks a behörighet of a share the successor gains in the teacher’s role', () => {
    const shared = input({ requirements: [post('a', OTHER, { shares: [{ teacherId: FROM, lessonsPerWeek: 2, minutesPerLesson: 60 } as never] })], qualifications: [{ userId: TO, subjectId: 'other-subject', minGradeLevel: 7, maxGradeLevel: 9, validFrom: null, validTo: null, basis: 'LEGITIMATION' } as never] });
    const later = handoverInput(args({ input: shared, requirementIds: new Set(['a']) }));
    const findings = judgeHandover({ before: shared, after: later, toId: TO, requirementIds: new Set(['a']), policy: { ...policy, overAllocationMode: 'OFF' } });
    expect(findings.map((finding) => [finding.code, finding.params.role])).toEqual([[STAFF_TEACHER_NOT_QUALIFIED, 'TEACHER']]);
  });

  it('judges no load when no post goes over, though an uppdrag does', () => {
    const tight = input({ employments: [employment(FROM), employment(TO, { teachingTargetMinutesPerWeek: 300 })] });
    const later = handoverInput(args({ input: tight, requirementIds: new Set(), duties: [duty('d', FROM)], dutyIds: new Set(['d']) }));
    expect(judgeHandover({ before: tight, after: later, toId: TO, requirementIds: new Set(), policy })).toEqual([]);
  });

  it('answers a reader without the periods with the worst stretch’s verdict, not the year’s', () => {
    // 300 minutes a week against 150 until January and 600 after: over in the first stretch, under the year's weighted target.
    const changed = input({
      requirements: [post('c', TO)],
      employments: [employment(TO, { periods: [{ validFrom: '2026-08-17', validTo: '2027-01-10', employmentPercent: 25, reductionPercent: 0, teachingTargetMinutesPerWeek: 150 }] })],
    });
    const figure = loadFigureOf(changed, TO, false);
    expect(figure.target).toBeGreaterThan(figure.minutes);
    expect(figure.status).toBe('OVER');
  });

  it('is silent for posts the successor already had', () => {
    expect(judgeHandover({ before: after, after, toId: TO, requirementIds: new Set(['a', 'b']), policy })).toEqual([]);
  });

  it('judges the year from the date for a successor with a period before it', () => {
    const changed = input({
      employments: [employment(FROM), employment(TO, { periods: [{ validFrom: '2026-08-17', validTo: '2027-01-10', employmentPercent: 25, reductionPercent: 0, teachingTargetMinutesPerWeek: 150 }] })],
      requirements: [post('a', FROM)],
    });
    const changedAfter = handoverInput(args({ input: changed, requirementIds: new Set(['a']) }));
    const scoped = { toId: TO, requirementIds: new Set(['a']), policy: { ...policy, qualificationMode: 'OFF' as const } };
    expect(judgeHandover({ before: changed, after: changedAfter, ...scoped })).toHaveLength(1);
    expect(judgeHandover({ before: fromDateInput(changed, '2027-01-11'), after: fromDateInput(changedAfter, '2027-01-11'), ...scoped })).toEqual([]);
  });

  it('names no figure to a reader without the periods', () => {
    const changed = input({
      employments: [employment(FROM), employment(TO, { periods: [{ validFrom: '2026-08-17', validTo: '2027-01-10', employmentPercent: 25, reductionPercent: 0, teachingTargetMinutesPerWeek: 150 }] })],
    });
    const later = handoverInput(args({ input: changed }));
    const scoped = { toId: TO, requirementIds: new Set(['a', 'b']), policy: { ...policy, qualificationMode: 'OFF' as const, showsPeriods: false } };
    const findings = judgeHandover({ before: changed, after: later, ...scoped });
    expect(findings.map((finding) => finding.code)).toEqual(['STAFF_TEACHER_OVER_TARGET_HIDDEN']);
    expect(findings[0]!.params).not.toHaveProperty('target');
    expect(findings[0]!.params).not.toHaveProperty('limit');
  });

  it('says the successor would teach more than the ordinance’s span allows, when the school checks it', () => {
    const scopeOf = jest.spyOn(assignmentScope, 'scopeOfTeacher').mockImplementation((asked) => {
      const after = asked.requirements.some((row) => row.id === 'a' && row.teacherId === TO);
      return { verdict: after ? 'OVER_MAX' : 'WITHIN', teachingHours: after ? 700 : 100, unregulatedHours: 0, unknownGradeHours: 0, ordinanceHighestHours: 600, assessment: null } as never;
    });
    const judged = { before: input(), after, toId: TO, requirementIds: new Set(['a', 'b']), scopeVersions: [], policy: { ...policy, qualificationMode: 'OFF' as const, overAllocationMode: 'OFF' as const, assignmentScopeMode: 'WARN' as const } };
    expect(judgeHandover(judged).map((finding) => [finding.code, finding.mode, finding.userId, finding.requirementIds])).toEqual([['STAFF_TEACHER_OVER_SCOPE', 'WARN', TO, ['a', 'b']]]);
    // No versions read (the school does not check, or the reader may not), nothing asked.
    expect(judgeHandover({ ...judged, scopeVersions: undefined })).toEqual([]);
    scopeOf.mockRestore();
  });

  it('asks the ordinance’s span only when the school checks it', () => {
    const findings = judgeHandover({ before: input(), after, toId: TO, requirementIds: new Set(['a', 'b']), policy: { ...policy, qualificationMode: 'OFF', overAllocationMode: 'OFF', assignmentScopeMode: 'REFUSE' }, scopeVersions: [] });
    expect(findings).toEqual([]);
  });
});

describe('the whole year as the handover leaves it', () => {
  // By post and date: the earlier versions lie beside the posts, not between them.
  const spans = (rows: readonly LoadRequirement[]) =>
    rows.map((row) => [row.id, row.teacherId, row.coTeacherId, row.startDate ?? null, row.endDate ?? null]).sort((a, b) => `${a[0]} ${a[3] ?? ''}`.localeCompare(`${b[0]} ${b[3] ?? ''}`));

  it('splits a row that changes hands at the date, whatever dates it already has', () => {
    const before = input({ requirements: [post('a', FROM), post('b', FROM, { startDate: '2026-09-01', endDate: '2027-05-01' }), post('c', FROM, { startDate: '2027-02-01' }), post('d', TO)] });
    const ids = new Set(['a', 'b', 'c']);
    const split = splitYearInput(before, handoverInput(args({ input: before, requirementIds: ids })), ids, '2027-01-11');
    expect(spans(everyRequirement(split))).toEqual([
      ['a', FROM, null, null, '2027-01-10'],
      ['a', TO, null, '2027-01-11', null],
      ['b', FROM, null, '2026-09-01', '2027-01-10'],
      ['b', TO, null, '2027-01-11', '2027-05-01'],
      ['c', TO, null, '2027-02-01', null],
      ['d', TO, null, null, null],
    ]);
    expect(spans(split.pastRequirements ?? []).map(([id, teacher]) => [id, teacher])).toEqual([['a', FROM], ['b', FROM]]);
  });

  it('does not count twice what the successor already had of a row', () => {
    const before = input({ requirements: [post('a', FROM, { coTeacherId: TO })] });
    const split = splitYearInput(before, handoverInput(args({ input: before, requirementIds: new Set(['a']) })), new Set(['a']), '2027-01-11');
    expect(spans(everyRequirement(split))).toEqual([
      ['a', FROM, TO, null, '2027-01-10'],
      ['a', TO, null, '2027-01-11', null],
    ]);
  });
});
