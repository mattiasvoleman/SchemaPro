// Vad kom in för nästa år mot ett eget orakel (klass för klass: de som redan står där plus flyttarna i
// planActivation), med den riktiga rostersOfYear och en tx som filtrerar en gemensam källa.
import { createTxMock } from '../../test/utils/prisma-mock';
import { planActivation, readActivationSource } from '../year-rollover/activation-plan';
import { readPreparedYear } from './prepared-year';

const d = (v: string) => new Date(`${v}T00:00:00.000Z`);
const years = [
  { id: 'A', name: '26/27', startDate: d('2026-08-17'), endDate: d('2027-06-11'), isActive: true, predecessorId: null, graduatingGradeLevel: 9 },
  { id: 'B', name: '27/28', startDate: d('2027-08-16'), endDate: d('2028-06-09'), isActive: false, predecessorId: 'A', graduatingGradeLevel: 9 },
];
const g = (id: string, academicYearId: string, gradeLevel: number, predecessorId: string | null = null, kind = 'CLASS') => ({ id, name: id, academicYearId, gradeLevel, predecessorId, kind, halfOfId: null });
const groups = [
  g('7A', 'A', 7), g('7B', 'A', 7), g('8A', 'A', 8), g('9A', 'A', 9), g('6X', 'A', 6),
  g('n7A', 'B', 7), g('n8A', 'B', 8, '7A'), g('n8B', 'B', 8, '7B', 'TEACHING_GROUP'), g('n9A', 'B', 9, '8A'),
];
const homes = ['7A', '7B', '8A', '9A', '6X', 'n7A', 'n8A', 'n9A', null];

function source(seed: number) {
  let s = seed;
  const rnd = (n: number) => (s = (s * 48271) % 2147483647) % n;
  return Array.from({ length: 120 }, (_, i) => ({ id: `p${String(i).padStart(3, '0')}`, role: 'STUDENT', isActive: rnd(7) !== 0, studentGroupId: homes[rnd(homes.length)] ?? null }));
}

describe('readPreparedYear beside an oracle of its own', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('seed %i: the classes, the sum and those without a place agree with the preview', async (seed) => {
    const students = source(seed);
    const tx = createTxMock();
    const match = (row: any, where: any = {}) => Object.entries(where).every(([k, v]: any) => (v && typeof v === 'object' && 'in' in v ? v.in.includes(row[k]) : row[k] === v));
    tx['academicYear']!['findUnique']!.mockResolvedValue(years[1]);
    tx['academicYear']!['findMany']!.mockResolvedValue(years);
    tx['studentGroup']!['findMany']!.mockImplementation(async (a: any) => groups.filter((row) => match(row, a?.where)));
    tx['user']!['findMany']!.mockImplementation(async (a: any) => students.filter((row) => match(row, a?.where)));
    tx['teachingRequirement']!['findMany']!.mockResolvedValue([]);
    tx['studentGroupMember']!['findMany']!.mockResolvedValue([]);

    const plan = planActivation((await readActivationSource(tx as never, 'B'))!, '2027-08-01');
    const expected = groups.filter((x) => x.academicYearId === 'B' && x.kind === 'CLASS').map((x) => ({
      name: x.name,
      pupils: students.filter((p) => p.isActive && p.studentGroupId === x.id).length + plan.writes.filter((w) => w.toGroupId === x.id).reduce((n, w) => n + w.studentIds.length, 0),
    }));
    const answer = await readPreparedYear(tx as never, { role: 'SCHOOL_ADMIN' }, 'B');
    expect(answer.classSizes.map((c) => ({ name: c.name, pupils: c.pupils }))).toEqual(expected);
    expect(answer.pupils).toBe(expected.reduce((n, c) => n + c.pupils, 0));
    expect(answer.withoutPlace).toBe(plan.unplaced.count);
    expect(expected.reduce((n, c) => n + c.pupils, 0)).toBeGreaterThan(20);
  });
});
