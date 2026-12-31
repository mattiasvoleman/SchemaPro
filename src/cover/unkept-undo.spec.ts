import { planUnkeptUndo } from './unkept-undo';

describe('Ångra on a pass that kept nothing', () => {
  it('does not refuse somebody who is on the pass already and only changes role (the third review)', () => {
    const plan = planUnkeptUndo({
      staying: [{ teacherId: 'A', role: 'ASSISTANT' }],
      removed: [{ teacherId: 'A', role: 'LEAD' }],
      absentTeacherId: 'A',
      awayElsewhere: new Set(),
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
});
