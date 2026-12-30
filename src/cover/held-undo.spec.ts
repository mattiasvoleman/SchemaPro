import { planHeldUndo, type HeldUndoInput } from './held-undo';

/** Teachers as letters: "A:L+C:A" is A as lead and C beside; "V:S" a vikarie. */
const rows = (shape: string) =>
  shape === ''
    ? []
    : shape.split('+').map((part) => {
        const [teacherId, role] = part.split(':') as [string, 'L' | 'A' | 'S'];
        return { teacherId, role: ({ L: 'LEAD', A: 'ASSISTANT', S: 'SUBSTITUTE' } as const)[role] };
      });
const shape = (teachers: ReadonlyArray<{ teacherId: string; role: string }>) =>
  teachers
    .map((t) => `${t.teacherId}:${t.role.slice(0, 1)}`)
    .sort()
    .join('+');
const pair = (lead: string | null, co: string | null = null) => ({ teacherId: lead, coTeacherId: co });

/** A vikarie V put in for `absent`, who was taken off; the pass as it is, the lesson then and now. */
const undo = (over: Partial<Omit<HeldUndoInput, 'teachers' | 'removed'>> & { on: string; removed?: string }) => {
  const { on, removed = '', ...rest } = over;
  return planHeldUndo({
    teachers: rows(on),
    substituteOut: null,
    removed: rows(removed),
    absentTeacherId: 'A',
    awayElsewhere: new Set(),
    kept: pair('A'),
    now: pair('A'),
    staysCancelled: false,
    gone: new Set(),
    held: false,
    heldByCo: false,
    leadHeldOff: false,
    lastDecision: true,
    ...rest,
  });
};

/** A pass that has begun, B holding the day A was taken off, on a lesson that has dropped B since. */
const begun = (over: Parameters<typeof undo>[0] | object = {}) =>
  undo({ on: 'B:A', removed: 'A:L', kept: pair('A', 'B'), now: pair('A'), held: true, heldByCo: true, ...over });

describe('Ångra on a pass that kept its lesson’s teachers', () => {
  it('takes off a begun, cancelled pass the co-teacher the lesson has dropped, who stayed only to hold the day (the third review, J1)', () => {
    const plan = begun({ staysCancelled: true });
    expect(shape(plan.after)).toBe('A:L');
    expect(plan.off).toEqual(['B']);
  });

  it.each([
    ['the lesson has them beside still', { now: pair('A', 'B') }, 'A:L+B:A'],
    ['the decision gave a vikarie, so they did not hold the day for it', { on: 'B:A+V:S', substituteOut: 'V', heldByCo: false }, 'A:L+B:A'],
    ['another decision holds a lead off the pass', { leadHeldOff: true }, 'A:L+B:A'],
    ['nobody takes the lead back', { gone: new Set(['A']) }, 'B:A'],
    ['the decision took the co-teacher off, not the lead', { on: 'A:L', removed: 'B:A', absentTeacherId: 'B' }, 'A:L+B:A'],
  ])('leaves a co-teacher on a begun pass when %s', (_case, over, after) => {
    expect(shape(begun(over).after)).toBe(after);
  });

  it.each([
    ['the lead, when the lesson has them beside now', { on: 'B:L+V:S', removed: 'A:L', substituteOut: 'V', now: pair('B', 'A') }, 'A:A+B:L'],
    ['the co-teacher, when the lesson has them as lead now', { on: 'C:A+V:S', removed: 'B:A', substituteOut: 'V', absentTeacherId: 'B', now: pair('B') }, 'B:L+C:A'],
    ['the lead, in the place a dropped co-teacher leaves', { on: 'C:L+B:A', now: pair('C', 'A') }, 'A:A+C:L'],
  ])('gives a begun pass back %s, their own role being another’s', (_case, over, after) => {
    expect(shape(begun({ heldByCo: 'on' in over && !over.on.includes('V'), ...over }).after)).toBe(after);
  });

  it.each([
    ['an absent teacher it did not take off', { on: 'B:L', removed: '', now: pair('B', 'A') }],
    ['the vikarie who leaves, though the lesson’s own by now', { on: 'B:L+V:S', removed: 'A:L', substituteOut: 'V', now: pair('B', 'V') }],
  ])('gives a begun pass nobody else: not %s', (_case, over) => {
    expect(shape(begun({ heldByCo: false, ...over }).after)).toBe('B:L');
  });

  it('puts back whom the decision took off and takes the vikarie, when the lesson is as it was', () => {
    const plan = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V' });
    expect(shape(plan.after)).toBe('A:L');
    expect(plan).toMatchObject({ off: ['V'], restoring: ['A'], released: true, reassigned: false });
    expect(shape(plan.on)).toBe('A:L');
  });

  it('leaves who stands in the other place while another decision is left, and gives the lesson its two with the last one', () => {
    const on = { on: 'B:L+V:S', removed: 'C:A', substituteOut: 'V', absentTeacherId: 'C', kept: pair('A', 'C'), now: pair('A', 'C') };
    expect(shape(undo({ ...on, lastDecision: false }).after)).toBe('B:L+C:A');
    const last = undo(on);
    expect(shape(last.after)).toBe('A:L+C:A');
    expect(last.off.sort()).toEqual(['B', 'V']);
  });

  it('gives the place of a lead the lesson does not name to the lesson’s lead: nothing gives one day alone a lead', () => {
    const plan = undo({ on: 'V:S', removed: 'B:L', substituteOut: 'V', absentTeacherId: 'B' });
    expect(shape(plan.after)).toBe('A:L');
    expect(plan).toMatchObject({ restoring: [], reassigned: true });
  });

  it('gives nobody the place of a co-teacher the lesson does not name, when it names none', () => {
    const plan = undo({ on: 'A:L+V:S', removed: 'B:A', substituteOut: 'V', absentTeacherId: 'B' });
    expect(shape(plan.after)).toBe('A:L');
  });

  it('writes nothing of a cancellation that took nobody off, when the pass has the lesson’s two (g1, g5)', () => {
    for (const [on, lesson] of [['A:L', pair('A')], ['A:L+D:A', pair('A', 'D')]] as const) {
      expect(undo({ on, kept: lesson, now: lesson })).toMatchObject({ off: [], on: [], restoring: [], released: true, kept: null });
      // Kept off the day’s places while another decision is left: nothing of the pass is judged then either.
      expect(undo({ on, kept: lesson, now: lesson, lastDecision: false })).toMatchObject({ off: [], on: [] });
    }
  });

  it('follows the lesson to a teacher it got while the pass was held, and says the day went to them', () => {
    const plan = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V', now: pair('C') });
    expect(shape(plan.after)).toBe('C:L');
    // A is back and off again in one go: no row is made for them, and they are not asked about a clash.
    expect(plan).toMatchObject({ off: ['V'], restoring: [], reassigned: true });
    expect(shape(plan.on)).toBe('C:L');
  });

  it('follows both teachers of a pass a cancellation left as it was (F2)', () => {
    const plan = undo({ on: 'A:L+B:A', kept: pair('A', 'B'), now: pair('C', 'D') });
    expect(shape(plan.after)).toBe('C:L+D:A');
    expect(plan.off.sort()).toEqual(['A', 'B']);
  });

  it('does not say the day went elsewhere when the absent teacher has it, whoever else came (F3)', () => {
    const plan = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V', now: pair('A', 'C') });
    expect(shape(plan.after)).toBe('A:L+C:A');
    expect(plan.reassigned).toBe(false);
  });

  it('gives the place to who has the lesson now while another vikarie holds the pass, and keeps that one for the role', () => {
    const plan = undo({ on: 'V:S+W:S', removed: 'A:L', substituteOut: 'V', now: pair('C') });
    expect(shape(plan.after)).toBe('C:L+W:S');
    // Not A, so A is asked about no clash.
    expect(plan).toMatchObject({ released: false, restoring: [], reassigned: true, kept: pair('C') });
  });

  it('gives the place to who has the lesson now while something else holds the pass cancelled', () => {
    const plan = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V', now: pair('C'), staysCancelled: true });
    expect(shape(plan.after)).toBe('C:L');
    expect(plan).toMatchObject({ released: false, kept: pair('C') });
  });

  it('puts back on a locked pass whom the lesson still has and keeps what it kept, and gives a rest’s place to the lesson’s lead', () => {
    const still = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V', staysCancelled: true });
    expect(shape(still.after)).toBe('A:L');
    expect(still.kept).toBeNull();
    const given = undo({ on: 'V:S', removed: 'B:L', substituteOut: 'V', absentTeacherId: 'B', now: pair('C'), staysCancelled: true });
    expect(shape(given.after)).toBe('C:L');
    expect(given.kept).toEqual(pair('C'));
  });

  it('gives the lesson’s teacher the place of a person who is no more on a pass that stays locked', () => {
    // Deleting them emptied what the pass kept for the role.
    const plan = undo({ on: '', removed: 'A:L', kept: pair(null), now: pair('C'), gone: new Set(['A']), staysCancelled: true });
    expect(shape(plan.after)).toBe('C:L');
    expect(plan.kept).toEqual(pair('C'));
  });

  it('does not take off the day’s co-teacher for being the lesson’s lead, while another decision keeps them from that place', () => {
    const plan = undo({ on: 'V:S+C:A', removed: 'A:L', substituteOut: 'V', now: pair('C'), awayElsewhere: new Set(['C']), staysCancelled: true, lastDecision: false });
    expect(shape(plan.after)).toBe('C:A');
  });

  it('leaves a locked pass’s place empty when the lesson has nobody there, or somebody another decision keeps off', () => {
    const nobody = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V', now: pair(null), staysCancelled: true });
    expect(shape(nobody.after)).toBe('');
    expect(nobody.kept).toEqual(pair(null));
    const away = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V', now: pair('C'), awayElsewhere: new Set(['C']), staysCancelled: true, lastDecision: false });
    expect(shape(away.after)).toBe('');
    // A is not on the pass: kept for nobody, so that a release gives the place to whoever the lesson names then, A too.
    expect(away.kept).toEqual(pair(null));
  });

  it('lists the new lead once when they stood beside, and gives the absent teacher the place the lesson has them in now', () => {
    const up = undo({ on: 'C:A+W:S', removed: 'A:L', kept: pair('A', 'C'), now: pair('C') });
    expect(shape(up.after)).toBe('C:L+W:S');
    const swapped = undo({ on: 'C:A+V:S+W:S', removed: 'A:L', substituteOut: 'V', kept: pair('A', 'C'), now: pair('C', 'A') });
    expect(shape(swapped.after)).toBe('A:A+C:L+W:S');
    expect(swapped.kept).toEqual(pair('C', 'A'));
  });

  it('keeps nobody for the place it leaves empty when the lesson’s teacher of now stands in as vikarie there', () => {
    const plan = undo({ on: 'V:S+C:S', removed: 'A:L', substituteOut: 'V', now: pair('C') });
    expect(shape(plan.after)).toBe('C:S');
    expect(plan.kept).toEqual(pair(null));
  });

  it('gets back exactly whom it took off on a pass that has begun or has a register, released or not', () => {
    const released = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V', now: pair('C'), held: true });
    expect(shape(released.after)).toBe('A:L');
    const locked = undo({ on: 'V:S+W:S', removed: 'A:L', substituteOut: 'V', now: pair('C'), held: true });
    expect(shape(locked.after)).toBe('A:L+W:S');
    expect(locked.kept).toBeNull();
  });

  it('keeps off whom another decision still keeps off, both putting back and following', () => {
    const back = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V', awayElsewhere: new Set(['A']), lastDecision: false });
    expect(shape(back.after)).toBe('');
    const follow = undo({ on: 'A:L', now: pair('C'), awayElsewhere: new Set(['C']), lastDecision: false });
    expect(shape(follow.after)).toBe('');
  });

  it('makes no row for a person who is no more, and the lesson’s teacher takes the place', () => {
    const plan = undo({ on: 'V:S', removed: 'E:L', substituteOut: 'V', absentTeacherId: 'E', gone: new Set(['E']), kept: pair(null), now: pair('D') });
    expect(shape(plan.after)).toBe('D:L');
    expect(plan.restoring).toEqual([]);
  });

  it('gives a grundschema lesson no second lead or co-teacher, and an exam’s pass its several co-teachers', () => {
    expect(shape(undo({ on: 'B:L', removed: 'A:L', lastDecision: false }).after)).toBe('B:L');
    expect(shape(undo({ on: 'B:A', removed: 'A:A', kept: pair('X', 'A'), now: pair('X', 'A'), lastDecision: false }).after)).toBe('B:A');
    expect(shape(undo({ on: 'B:A', removed: 'A:A', now: null }).after)).toBe('A:A+B:A');
  });

  it('follows nothing on a pass that is no lesson’s any more', () => {
    const plan = undo({ on: 'V:S', removed: 'A:L', substituteOut: 'V', now: null });
    expect(shape(plan.after)).toBe('A:L');
    expect(plan.released).toBe(true);
  });

  it('keeps one person once: whoever stands on the pass in another role is not put on it again', () => {
    // On a pass that stays locked, so that nothing follows.
    const plan = undo({ on: 'A:A', removed: 'A:L', staysCancelled: true, lastDecision: false });
    expect(shape(plan.after)).toBe('A:A');
    expect(plan.on).toEqual([]);
    // Who takes over as lead and stood beside is listed once, as the lead.
    expect(shape(undo({ on: 'A:A', removed: 'B:L', lastDecision: false }).after)).toBe('A:L');
    // Taken off the lead's place while the lesson has them beside: the lead is the lesson's, and they stand once.
    expect(shape(undo({ on: 'A:A', removed: 'A:L', kept: pair('X', 'A'), now: pair('X', 'A'), lastDecision: false }).after)).toBe('A:A+X:L');
  });

  it('gives the pass the lesson’s two with the last decision, whatever stood on it, released or not', () => {
    for (const [on, removed, now, expected] of [
      // A lead and a co-teacher the lesson does not name, and one it has dropped.
      ['B:L+C:A+V:S', 'A:L', pair('A'), 'A:L'],
      ['C:L+B:A', '', pair('D', 'E'), 'D:L+E:A'],
      // The lesson’s two have swapped, or it names one person for both, or nobody.
      ['A:L+V:S', 'B:A', pair('B', 'A'), 'A:A+B:L'],
      ['B:L+V:S', 'A:A', pair('C', 'C'), 'C:L'],
      ['B:L+V:S', 'A:A', pair(null), ''],
    ] as const) {
      const undone = { on, removed, substituteOut: 'V', kept: pair('X', 'Y'), now };
      expect(shape(undo(undone).after)).toBe(expected);
      const cancelled = undo({ ...undone, staysCancelled: true });
      expect([shape(cancelled.after), cancelled.released, cancelled.kept]).toEqual([expected, false, { teacherId: now.teacherId, coTeacherId: now.coTeacherId === now.teacherId ? null : now.coTeacherId }]);
    }
  });

  it('keeps the pass out of that rule while a vikarie stays or comes back, and when it follows nothing', () => {
    // W is a vikarie still: the undo gives its own decision’s place and leaves the rest.
    expect(shape(undo({ on: 'B:L+V:S+W:S', removed: 'C:A', substituteOut: 'V', absentTeacherId: 'C', kept: pair('A', 'C'), now: pair('A', 'C') }).after)).toBe('B:L+C:A+W:S');
    expect(shape(undo({ on: 'B:A', removed: 'W:S', absentTeacherId: 'W' }).after)).toBe('B:A+W:S');
    expect(shape(undo({ on: 'B:L+V:S', removed: 'C:A', substituteOut: 'V', absentTeacherId: 'C', now: pair('A'), held: true }).after)).toBe('B:L+C:A');
    expect(shape(undo({ on: 'B:L+V:S', removed: 'C:A', substituteOut: 'V', absentTeacherId: 'C', now: null }).after)).toBe('B:L+C:A');
  });

  it('takes the co-teacher who held the day off it when what they held it for is undone, while other decisions are left', () => {
    const on = { removed: 'A:L', heldByCo: true, lastDecision: false, staysCancelled: true };
    // The lesson names no lead to wait for.
    expect(shape(undo({ ...on, on: 'B:A', kept: pair('A', 'B'), now: pair(null) }).after)).toBe('');
    // The lesson has given the day its lead since, so no lead comes back that was not there.
    expect(shape(undo({ ...on, on: 'C:L+B:A', kept: pair('A', 'B'), now: pair('C') }).after)).toBe('C:L');
    // Not while another decision holds a lead off the day.
    expect(shape(undo({ ...on, on: 'C:L+B:A', kept: pair('A', 'B'), now: pair('C'), leadHeldOff: true }).after)).toBe('B:A+C:L');
    // Nor when the decision did not leave the day to them.
    expect(shape(undo({ ...on, on: 'C:L+B:A', kept: pair('A', 'B'), now: pair('C'), heldByCo: false }).after)).toBe('B:A+C:L');
  });
});
