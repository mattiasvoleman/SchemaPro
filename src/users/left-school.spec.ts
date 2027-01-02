import type { ActivationYear } from '../year-rollover/activation-plan';
import { whoLeft, type CandidatePupil, type LatestSegment, type WalkedGroup } from './left-school';

const year = (id: string, startDate: string, endDate: string, more: Partial<ActivationYear> = {}): ActivationYear => ({
  id,
  name: id,
  startDate,
  endDate,
  isActive: false,
  predecessorId: null,
  graduatingGradeLevel: 9,
  ...more,
});

// 25/26 -> 26/27 -> 27/28 (active). The rollover carries 7 and 8 forward; a 9 has no successor.
const YEARS = [
  year('25/26', '2025-08-18', '2026-06-12'),
  year('26/27', '2026-08-17', '2027-06-11', { predecessorId: '25/26' }),
  year('27/28', '2027-08-16', '2028-06-09', { predecessorId: '26/27', isActive: true }),
];

const group = (id: string, academicYearId: string, gradeLevel: number, predecessorId: string | null = null): WalkedGroup => ({
  id,
  academicYearId,
  gradeLevel,
  predecessorId,
});

const GROUPS = [
  group('7A-25', '25/26', 7),
  group('8A-25', '25/26', 8),
  group('9A-25', '25/26', 9),
  group('8A-26', '26/27', 8, '7A-25'),
  group('9A-26', '26/27', 9, '8A-25'),
  group('6A-26', '26/27', 6),
  group('9A-27', '27/28', 9, '8A-26'),
];

const segment = (academicYearId: string, studentGroupId: string | null, gradeLevel: number, validTo: string | null): LatestSegment => ({
  academicYearId,
  studentGroupId,
  gradeLevel,
  validTo,
});

const pupil = (id: string, latest: LatestSegment, fromRegister = false): CandidatePupil => ({ id, latest, fromRegister });

const ids = (pupils: CandidatePupil[]) =>
  whoLeft(YEARS, GROUPS, pupils).map((listed) => [listed.academicYearId, listed.studentIds]);

describe('whoLeft', () => {
  it('names a pupil whose class at the last grade held to the läsår\'s last day, under that läsår', () => {
    const listed = whoLeft(YEARS, GROUPS, [pupil('a', segment('26/27', '9A-26', 9, '2027-06-12'), true)]);
    expect(listed).toEqual([
      { academicYearId: '26/27', name: '26/27', endDate: '2027-06-11', studentIds: ['a'], registerIds: ['a'] },
    ]);
  });

  it('names each earlier läsår by itself, the latest first, ids sorted', () => {
    expect(
      ids([
        pupil('z', segment('25/26', '9A-25', 9, '2026-06-13')),
        pupil('b', segment('26/27', '9A-26', 9, '2027-06-12')),
        pupil('a', segment('26/27', '9A-26', 9, '2027-06-12')),
      ]),
    ).toEqual([
      ['26/27', ['a', 'b']],
      ['25/26', ['z']],
    ]);
  });

  it('leaves out a pupil taken out of the class before the läsår was over, and one still in a class', () => {
    expect(
      ids([
        // Removed in March: lacks a class for another reason. The last day itself is not held either.
        pupil('march', segment('26/27', '9A-26', 9, '2027-03-02')),
        pupil('last', segment('26/27', '9A-26', 9, '2027-06-11')),
        pupil('open', segment('26/27', '9A-26', 9, null)),
      ]),
    ).toEqual([]);
  });

  it('leaves out a pupil below the last grade whose class had no successor, and one whose class carries on', () => {
    expect(
      ids([
        pupil('six', segment('26/27', '6A-26', 6, '2027-06-12')),
        // 8A-26 carries on into 9A-27: this pupil was never a graduate, whatever took the class from them.
        pupil('carries', segment('26/27', '8A-26', 8, '2027-06-12')),
      ]),
    ).toEqual([]);
  });

  it('follows the links from the class, as the activation does, before it asks about the grade', () => {
    // 8A-25 -> 9A-26, which has no successor: a pupil left in the older läsår broke off at grade 9.
    expect(ids([pupil('s', segment('25/26', '8A-25', 8, '2026-06-13'))])).toEqual([['25/26', ['s']]]);
  });

  it('takes the graduating grade of the läsår after the one the pupil broke off in, not of the active one', () => {
    // 26/27 ended at årskurs 6, 27/28 ends at 9: a sixth-year who left at the end of 25/26 was a graduate.
    const lower = YEARS.map((each) => (each.id === '26/27' ? { ...each, graduatingGradeLevel: 6 } : each));
    expect(
      whoLeft(lower, GROUPS, [pupil('six', segment('25/26', null, 6, '2026-06-13'))]).map((listed) => listed.studentIds),
    ).toEqual([['six']]);
  });

  it('judges a class that has been deleted by the grade the segment kept', () => {
    expect(
      ids([
        pupil('nine', segment('26/27', null, 9, '2027-06-12')),
        pupil('seven', segment('26/27', null, 7, '2027-06-12')),
      ]),
    ).toEqual([['26/27', ['nine']]]);
  });

  it('leaves out a pupil in the active läsår, a year outside the chain, and every pupil with no active läsår', () => {
    const inActive = pupil('a', segment('27/28', '9A-27', 9, '2028-06-10'));
    const elsewhere = pupil('b', segment('20/21', '9A-20', 9, '2021-06-12'));
    expect(ids([inActive, elsewhere])).toEqual([]);
    const idle = YEARS.map((each) => ({ ...each, isActive: false }));
    expect(whoLeft(idle, GROUPS, [pupil('a', segment('26/27', '9A-26', 9, '2027-06-12'))])).toEqual([]);
  });

  it('names nobody where the läsår rolled into has no graduating grade', () => {
    const noGrade = YEARS.map((each) => ({ ...each, graduatingGradeLevel: null }));
    expect(whoLeft(noGrade, GROUPS, [pupil('a', segment('26/27', '9A-26', 9, '2027-06-12'))])).toEqual([]);
  });
});
