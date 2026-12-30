import { undoInputs, type UndoneDecision } from './undo-inputs';

const decision = (over: Partial<UndoneDecision> = {}): UndoneDecision => ({ id: '1', decision: 'SUBSTITUTE', absentTeacherId: 'A', substituteId: 'V', removedTeachers: [{ teacherId: 'A', role: 'LEAD' }], ...over });
const teachers = [
  { teacherId: 'V', role: 'SUBSTITUTE' },
  { teacherId: 'B', role: 'ASSISTANT' },
];

describe('what the planners of Ångra are told', () => {
  it('says that the only decision is the last, and takes its vikarie off', () => {
    const only = decision();
    const inputs = undoInputs({ decision: only, decisions: [only], teachers });
    expect(inputs.substituteOut).toBe('V');
    expect(inputs.staying).toEqual([{ teacherId: 'B', role: 'ASSISTANT' }]);
    expect(inputs.held).toMatchObject({ teachers, substituteOut: 'V', lastDecision: true, leadHeldOff: false, heldByCo: false, absentTeacherId: 'A', removed: only.removedTeachers });
    expect(inputs.unkept).toMatchObject({ staying: inputs.staying, substituteOut: 'V', lastDecision: true });
  });

  it('keeps a vikarie another decision names, and tells of the others: whom they keep off, and whether one holds a lead off', () => {
    const mine = decision({ id: '2' });
    const other = decision({ id: '1', absentTeacherId: 'B', removedTeachers: [{ teacherId: 'B', role: 'LEAD' }] });
    const gone = decision({ id: '0', absentTeacherId: 'C', substituteId: null, decision: 'CANCELLED', removedTeachers: [] });
    const inputs = undoInputs({ decision: mine, decisions: [gone, other, mine], teachers });
    expect(inputs.substituteOut).toBeNull();
    expect(inputs.staying).toEqual(teachers);
    expect(inputs.held).toMatchObject({ lastDecision: false, leadHeldOff: true });
    expect([...inputs.held.awayElsewhere]).toEqual(['C', 'B']);
    // Somebody who stands on the day although another decision names them is not kept off a pass that follows its lesson.
    expect([...inputs.unkept.awayElsewhere]).toEqual(['C']);
  });

  it.each([
    ['SUBSTITUTE', false],
    ['CANCELLED', false],
    ['CO_TEACHER', true],
    ['SUPERVISED_STUDY', true],
  ])('%s: whether the day was left to who stood beside is %s', (kind, held) => {
    const only = decision({ decision: kind });
    const inputs = undoInputs({ decision: only, decisions: [only], teachers });
    expect(inputs.held.heldByCo).toBe(held);
    expect(inputs.unkept.heldByCo).toBe(held);
  });
});
