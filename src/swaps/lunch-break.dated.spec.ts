import { LunchBreakRule, type LunchBreakFacts, type WindowedLock } from './lunch-break';

/*
 * Klassens lunchrast och lektioner med datum (E7a, lunchdomaren och datum), as the board's rule asks it of a world and a change.
 *
 * class-lunch.dated.spec.ts holds the arithmetic to the engine over 700 worlds; this holds what the rule makes of it: the periods the weeks of the locks and the landings cut the läsår
 * into, a landing asked in its own periods, the period said in dates, and the changes that move nothing and change the weeks (a cut, a merge, the parity of a lesson).
 */

// 7A eats 30 minutes in 11:00-12:30 on Mondays; the läsår is eight whole weeks from Monday 2026-08-17 (ISO week 34, an even week) to Sunday 2026-10-11.
const YEAR = { span: { startDate: '2026-08-17', endDate: '2026-10-11' } };
const facts = (locks: WindowedLock[], extra: Partial<LunchBreakFacts> = {}): LunchBreakFacts => ({
  rule: { startMinutes: 660, endMinutes: 750, minutes: 30 },
  eating: new Set(['7A', '7B']),
  names: new Map([['7A', '7A'], ['7B', '7B']]),
  reach: new Map([['7A', ['7A']], ['7B', ['7B']]]),
  locks,
  meals: [],
  year: YEAR,
  ...extra,
});
const lock = (id: string, klass: string, start: number, end: number, window?: WindowedLock['window']): WindowedLock => ({
  id,
  dayOfWeek: 1,
  startMinutes: start,
  endMinutes: end,
  groupIds: [klass],
  ...(window ? { window } : {}),
});
const landing = (id: string | null, klass: string, start: number, end: number, window?: { startDate: string | null; endDate: string | null; recurrence?: 'ALL_WEEKS' | 'ODD_WEEKS' | 'EVEN_WEEKS' }) => ({
  id,
  groupIds: [klass],
  slot: { dayOfWeek: 1, startMinutes: start, endMinutes: end },
  ...(window ? { window } : {}),
});

describe('a lesson with dates is a lock in the periods it runs in', () => {
  // 7A's lock 11:00-11:45 runs all year; a lesson 11:45-12:30 would take the last start of the break.
  const everyWeek = lock('a', '7A', 660, 705);

  it('refuses a lesson of the autumn that takes the break there, says the part of the läsår, and takes nothing of the spring', () => {
    const rule = new LunchBreakRule(facts([everyWeek]));
    const autumn = { startDate: null, endDate: '2026-09-13' }; // the first four weeks
    const verdicts = rule.introducedBy([landing(null, '7A', 705, 750, autumn)], new Set());
    expect(verdicts).toEqual([
      expect.objectContaining({ classId: '7A', kind: 'NO_BREAK', period: 0, periodFrom: '2026-08-17', periodTo: '2026-09-13', periodStretches: 1 }),
    ]);
    // The same lesson in the spring half is asked in the spring's period alone.
    const spring = rule.introducedBy([landing(null, '7A', 705, 750, { startDate: '2026-09-14', endDate: null })], new Set());
    expect(spring).toEqual([expect.objectContaining({ kind: 'NO_BREAK', periodFrom: '2026-09-14', periodTo: '2026-10-11' })]);
    // And a lesson that runs the whole läsår takes it in both.
    expect(rule.introducedBy([landing(null, '7A', 705, 750)], new Set()).map((entry) => entry.period)).toEqual([undefined]);
  });

  it('counts a lock of the autumn against a lesson of the autumn and not of the spring', () => {
    const autumnLock = lock('x', '7A', 705, 750, { startDate: null, endDate: '2026-09-13' });
    const rule = new LunchBreakRule(facts([everyWeek, autumnLock]));
    // The autumn already leaves 7A no break: asked in the autumn nothing is blamed on a lesson that arrives there (låt stå)...
    expect(rule.standing().map((entry) => [entry.classId, entry.period])).toEqual([['7A', 0]]);
    expect(rule.introducedBy([landing(null, '7A', 750, 780, { startDate: null, endDate: '2026-09-13' })], new Set())).toEqual([]);
    // ... and the spring, where the autumn lock does not run, is asked of what lands in it.
    expect(rule.introducedBy([landing(null, '7A', 705, 750, { startDate: '2026-09-14', endDate: null })], new Set()).map((entry) => entry.periodFrom)).toEqual(['2026-09-14']);
  });

  it('asks a lock that is moved in the periods it runs in: it leaves where it stood, and arrives where it lands, in its own weeks', () => {
    const autumnLock = lock('x', '7A', 705, 750, { startDate: null, endDate: '2026-09-13' });
    const rule = new LunchBreakRule(facts([everyWeek, autumnLock]));
    // The autumn lock moves to 12:00-12:30 (it leaves 11:45-12:30): the autumn still has no break (12:00-12:30 and 11:00-11:45 leave 11:45-12:00), and the spring is untouched.
    expect(rule.introducedBy([landing('x', '7A', 720, 750, { startDate: null, endDate: '2026-09-13' })], new Set(['x']))).toEqual([]);
  });
});

describe('a change that moves nothing and changes the weeks', () => {
  it('asks the class\'s break of a lesson that is made a lesson of the odd weeks only where the periods keep it (the engine takes it out of a period that has no odd week)', () => {
    // 7A: a lock 11:00-11:45 every week, and a lesson 11:45-12:30 that runs every week now, so that 7A already has no break; nothing is blamed on the change of its weeks.
    const everyWeekLock = lock('a', '7A', 660, 705);
    const second = lock('b', '7A', 705, 750);
    const rule = new LunchBreakRule(facts([everyWeekLock, second]));
    expect(rule.introducedBy([landing('b', '7A', 705, 750, { startDate: null, endDate: null, recurrence: 'ODD_WEEKS' })], new Set(['b']))).toEqual([]);
  });

  it('refuses a lesson that was Generera\'s own (no lock) and becomes a lesson of the odd weeks in the window (g568b L-7): the class\'s break is asked as of a lock', () => {
    const rule = new LunchBreakRule(facts([lock('a', '7A', 660, 705)]));
    // Nothing is dated in the world, and the landing is of the odd weeks only: the cut is none, and the engine reads a lock of the odd weeks as every week's.
    expect(rule.introducedBy([landing('g', '7A', 705, 750, { startDate: null, endDate: null, recurrence: 'ODD_WEEKS' })], new Set(['g'])).map((entry) => [entry.classId, entry.kind])).toEqual([['7A', 'NO_BREAK']]);
  });
});

describe('a cut or a merge of a lesson of the odd weeks, which moves nothing and can change what the engine says', () => {
  // The smallest world the engine's oracle found (the cut of the läsår into periods by a lock of 7B on Tuesdays in the first week): 7A has a lock 11:00-11:45 every week and a lesson 11:45-12:30
  // of the odd weeks over the whole läsår. The first week is an EVEN week (ISO 34), so the period of the first week alone has no odd week, and the engine takes the odd lesson out of it
  // (a mask that would be nothing is no mask, so it is taken out only where the lesson has other periods).
  const filler = lock('f', '7B', 660, 700, { startDate: '2026-08-17', endDate: '2026-08-23' });
  const every = lock('u', '7A', 660, 705);
  const whole = lock('o', '7A', 705, 750, { startDate: null, endDate: null, recurrence: 'ODD_WEEKS' });
  const world = facts([every, whole, { ...filler, dayOfWeek: 2 }]);
  const firstHalf = landing('o', '7A', 705, 750, { startDate: '2026-08-17', endDate: '2026-08-23', recurrence: 'ODD_WEEKS' });
  const secondHalf = landing(null, '7A', 705, 750, { startDate: '2026-08-24', endDate: null, recurrence: 'ODD_WEEKS' });

  it('says what the engine says of the world as it stands: the lesson is out of the first week, so 7A has a break there, and none in the others', () => {
    const rule = new LunchBreakRule(world);
    expect(rule.standing().map((entry) => [entry.classId, entry.period, entry.periodFrom])).toEqual([['7A', 1, '2026-08-24']]);
  });

  it('refuses the cut (g568b: the judge never says yes to what Generera refuses): its first half is a lesson of one even week alone, and is held there', () => {
    const rule = new LunchBreakRule(world);
    const verdicts = rule.introducedBy([firstHalf, secondHalf], new Set(['o']));
    expect(verdicts).toEqual([expect.objectContaining({ classId: '7A', kind: 'NO_BREAK', period: 0, periodFrom: '2026-08-17', periodTo: '2026-08-23' })]);
  });

  it('lets the merge of the two halves through: put together, the lesson is out of the first week again, and that is no worse', () => {
    const halves = facts([every, { ...lock('o', '7A', 705, 750, { startDate: '2026-08-17', endDate: '2026-08-23', recurrence: 'ODD_WEEKS' }) }, lock('p', '7A', 705, 750, { startDate: '2026-08-24', endDate: null, recurrence: 'ODD_WEEKS' }), { ...filler, dayOfWeek: 2 }]);
    const rule = new LunchBreakRule(halves);
    expect(rule.introducedBy([landing('o', '7A', 705, 750, { startDate: null, endDate: null, recurrence: 'ODD_WEEKS' })], new Set(['o', 'p']))).toEqual([]);
  });
});

describe('a world and a landing with no dates', () => {
  it('is asked as it always was: no period in the answer, whatever the year says', () => {
    const rule = new LunchBreakRule(facts([lock('a', '7A', 660, 705)]));
    expect(rule.introducedBy([landing(null, '7A', 705, 750)], new Set())).toEqual([{ classId: '7A', className: '7A', dayOfWeek: 1, kind: 'NO_BREAK' }]);
  });
});
