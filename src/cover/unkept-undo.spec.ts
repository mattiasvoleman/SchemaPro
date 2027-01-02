import { planUnkeptUndo } from './unkept-undo';

describe('Ångra on a pass that kept nothing', () => {
  it('does not refuse somebody who is on the pass already and only changes role (the third review)', () => {
    const plan = planUnkeptUndo({
      staying: [{ teacherId: 'A', role: 'ASSISTANT' }],
      removed: [{ teacherId: 'A', role: 'LEAD' }],
      absentTeacherId: 'A',
      awayElsewhere: new Set(),
      gone: new Set(),
      now: { teacherId: 'A', coTeacherId: null },
      substituteOut: null,
      heldByCo: false,
      leadHeldOff: false,
      lastDecision: true,
      held: false,
    });
    // `restore` is whom the service refuses when they teach elsewhere then.
    expect(plan).toMatchObject({ put: [{ teacherId: 'A', role: 'LEAD' }], leaving: ['A'], restore: [] });
  });

  /** The absent A was led by, with B beside them; B has since left the school. */
  const left = {
    staying: [],
    removed: [
      { teacherId: 'A', role: 'LEAD' as const },
      { teacherId: 'B', role: 'ASSISTANT' as const },
    ],
    absentTeacherId: 'A',
    awayElsewhere: new Set<string>(),
    gone: new Set(['B']),
    substituteOut: 'V',
    heldByCo: false,
    leadHeldOff: false,
    lastDecision: true,
    held: false,
  };

  it('has no row to make of a person who has left the school since, on a lesson of no grundschema', () => {
    expect(planUnkeptUndo({ ...left, now: null })).toEqual({ put: [{ teacherId: 'A', role: 'LEAD' }], restore: [{ teacherId: 'A', role: 'LEAD' }], leaving: [], reassigned: false });
  });

  it('gives the role to whom the grundschema has now, if the one who held it has left', () => {
    const plan = planUnkeptUndo({ ...left, held: true, now: { teacherId: 'A', coTeacherId: 'C' } });
    expect(plan.put).toEqual([
      { teacherId: 'A', role: 'LEAD' },
      { teacherId: 'C', role: 'ASSISTANT' },
    ]);
    expect(plan.reassigned).toBe(true);
  });

  it('does not let a vikarie who has left keep the pass out of the rule', () => {
    const plan = planUnkeptUndo({
      ...left,
      removed: [{ teacherId: 'A', role: 'LEAD' }, { teacherId: 'B', role: 'SUBSTITUTE' }],
      now: { teacherId: 'C', coTeacherId: null },
    });
    expect(plan.put).toEqual([{ teacherId: 'C', role: 'LEAD' }]);
  });

  it('gives the pass the lesson’s two when the vikarie taken off has left, not only the role the absent teacher had', () => {
    const plan = planUnkeptUndo({
      ...left,
      removed: [{ teacherId: 'A', role: 'LEAD' }, { teacherId: 'B', role: 'SUBSTITUTE' }],
      now: { teacherId: 'C', coTeacherId: 'D' },
    });
    expect(plan.put).toEqual([
      { teacherId: 'C', role: 'LEAD' },
      { teacherId: 'D', role: 'ASSISTANT' },
    ]);
  });
});
