import type { PrismaClient } from '@prisma/client';
import { mergeRemoved, parseRemoved, staleVikarie, vikarieLeaving, withNamers, writeDecision, type DecisionRow, type RemovedTeacher } from './cover-decisions';

/** What a decision remembers of a vikarie who left a pass, and who leaves it when their absent teacher's pair is decided again (cover-decisions.ts). */

const vikarie = (took?: string[]): RemovedTeacher => ({ teacherId: 'v', role: 'SUBSTITUTE', ...(took ? { took } : {}) });
const decisions = [
  { id: 'a', substituteId: 'v' },
  { id: 'b', substituteId: 'w' },
  { id: 'c', substituteId: 'v' },
];

describe('the memory on a vikarie’s row', () => {
  it('notes the decisions that name the vikarie, and nothing on a row that is no vikarie’s or that nobody names', () => {
    expect(withNamers(vikarie(), decisions)).toEqual(vikarie(['a', 'c']));
    expect(withNamers({ teacherId: 'v', role: 'LEAD' }, decisions)).toStrictEqual({ teacherId: 'v', role: 'LEAD' });
    expect(withNamers(vikarie(), [{ id: 'b', substituteId: 'w' }])).toStrictEqual(vikarie());
  });

  it('is read back from the column, and anything else in its place is left out', () => {
    expect(parseRemoved([{ teacherId: 'v', role: 'SUBSTITUTE', took: ['a', 7, null, 'c'] }])).toStrictEqual([vikarie(['a', 'c'])]);
    expect(parseRemoved([{ teacherId: 'v', role: 'SUBSTITUTE', took: 'a' }, { teacherId: 'w', role: 'LEAD', took: [] }])).toStrictEqual([vikarie(), { teacherId: 'w', role: 'LEAD' }]);
  });

  it('is kept through a later write of the same decision, with what that one noted, and the first entry’s role', () => {
    expect(mergeRemoved([vikarie(['a'])], [vikarie(['c', 'a'])])).toEqual([vikarie(['a', 'c'])]);
    expect(mergeRemoved([vikarie()], [vikarie(['c'])])).toEqual([vikarie(['c'])]);
    expect(mergeRemoved([vikarie(['a'])], [vikarie()])).toEqual([vikarie(['a'])]);
    expect(mergeRemoved([{ teacherId: 'v', role: 'ASSISTANT' }], [vikarie(['c'])])).toEqual([{ teacherId: 'v', role: 'ASSISTANT', took: ['c'] }]);
  });
});

describe('the vikarie who leaves when the pair of an away one is decided again', () => {
  const substitute = { id: 'a', decision: 'SUBSTITUTE', substituteId: 'v' };
  const on = [{ teacherId: 'v', role: 'SUBSTITUTE' }];

  it('is the one the pair’s SUBSTITUTE decision names, still on the pass without the absent teacher', () => {
    expect(staleVikarie(substitute, on, 'x')).toBe('v');
    expect(vikarieLeaving(substitute, [substitute], on, 'x')).toBe('v');
  });

  it.each([
    ['there is no decision', undefined, on],
    ['the decision is another', { id: 'a', decision: 'SUPERVISED_STUDY', substituteId: null }, on],
    ['the decision names nobody', { id: 'a', decision: 'SUBSTITUTE', substituteId: null }, on],
    ['the absent teacher is on the pass again', substitute, [...on, { teacherId: 'x', role: 'LEAD' }]],
    ['the vikarie has left the pass', substitute, []],
    ['they are on it as the lesson’s own teacher', substitute, [{ teacherId: 'v', role: 'LEAD' }]],
  ])('is nobody when %s', (_when, decision, teachers) => {
    expect(staleVikarie(decision, teachers, 'x')).toBeNull();
    expect(vikarieLeaving(decision, [], teachers, 'x')).toBeNull();
  });

  it('is nobody when another decision on the pass names them too', () => {
    expect(vikarieLeaving(substitute, [substitute, { id: 'b', substituteId: 'v' }], on, 'x')).toBeNull();
  });
});

describe('the time of a decision', () => {
  it('is later than that of the one written before it in the same transaction, within one millisecond too, whether the row is new or replaced', async () => {
    const written: Date[] = [];
    const take = jest.fn(async ({ data }: { data: { decidedAt: Date } }) => void written.push(data.decidedAt));
    const tx = { teacherAbsenceCover: { create: take, update: take } } as unknown as PrismaClient;
    const args = { schoolId: 's', absenceId: 'b', lessonId: 'l', absentTeacherId: 'x', decision: 'SUBSTITUTE' as const, removed: [vikarie()], substituteId: 'w', decidedByUserId: null };
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    await writeDecision(tx, { ...args, existing: { id: 'd', removedTeachers: [] } as unknown as DecisionRow });
    await writeDecision(tx, { ...args, existing: undefined });
    await writeDecision(tx, { ...args, existing: undefined });
    clock.mockRestore();
    expect(written.map((at) => at.getTime() - 1_800_000_000_000)).toEqual([0, 1, 2]);
  });
});
