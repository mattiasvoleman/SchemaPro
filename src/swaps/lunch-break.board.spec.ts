import { lockOf, LunchBreakRule, standingLockOf, type LockSource, type LunchLanding, type LunchBreakFacts, type WindowedLock } from './lunch-break';

/*
 * TWO QUESTIONS, ONE RULE (L1). Would Generera refuse (the lessons it keeps: `locks`), and has the class its break in the week as it stands (those and the rest of the board: `unkept`).
 * The window is 11:00–12:30 and the break 30 minutes; 7A is the one class.
 */

const source = (id: string, start: number, end: number, over: Partial<LockSource> = {}): LockSource => ({
  id, studentGroupId: '7A', extraGroupIds: [], studentIds: [], dayOfWeek: 1, startMinutes: start, endMinutes: end, isLocked: false, isGenerated: true, startDate: null, endDate: null, ...over,
});
const kept = (id: string, start: number, end: number, over: Partial<LockSource> = {}): WindowedLock => lockOf(source(id, start, end, { isLocked: true, ...over }))!;
const unkept = (id: string, start: number, end: number, over: Partial<LockSource> = {}): WindowedLock => standingLockOf(source(id, start, end, over));
const landing = (id: string, start: number, end: number): LunchLanding => ({ id, groupIds: ['7A'], slot: { dayOfWeek: 1, startMinutes: start, endMinutes: end } });

const ruleOf = (locks: WindowedLock[], rest: WindowedLock[] = [], over: Partial<LunchBreakFacts> = {}): LunchBreakRule =>
  new LunchBreakRule({ rule: { startMinutes: 660, endMinutes: 750, minutes: 30 }, eating: new Set(['7A']), names: new Map([['7A', '7A']]), reach: new Map([['7A', ['7A']]]), locks, unkept: rest, meals: [], ...over });
const days = (verdicts: ReadonlyArray<{ className: string; dayOfWeek: number; kind: string }>): string[] => verdicts.map((entry) => `${entry.className}|${entry.dayOfWeek}|${entry.kind}`);
const nothing = new Set<string>();

describe('the lock a lesson on the board is', () => {
  it('is one for every lesson, and lockOf gives it only for the ones Generera keeps', () => {
    const loose = source('a', 660, 720);
    expect(lockOf(loose)).toBeNull();
    expect(standingLockOf(loose)).toEqual({ id: 'a', dayOfWeek: 1, startMinutes: 660, endMinutes: 720, groupIds: ['7A'] });
  });
});

describe('the question of Generera and the question of the week as it stands', () => {
  // 11:00–11:30 and 12:00–12:30 are the machine's: a lesson at 11:30–12:00 takes the last break of the week, and none of Generera's.
  const rule = () => ruleOf([], [unkept('a', 660, 690), unkept('b', 720, 750)]);

  it('gives two answers where the machine holds the lessons', () => {
    expect(rule().standing()).toEqual([]);
    expect(rule().standingOnBoard()).toEqual([]);
    expect(rule().introducedBy([landing('x', 690, 720)], nothing)).toEqual([]);
    expect(days(rule().introducedOnBoard([landing('x', 690, 720)], nothing))).toEqual(['7A|1|NO_BREAK']);
    expect(days(rule().introducedByProposal([landing('x', 690, 720)], nothing))).toEqual(['7A|1|NO_BREAK']);
  });

  it('takes a lesson that moves out of where it stood, in both', () => {
    expect(rule().introducedByProposal([landing('a', 690, 720)], new Set(['a']))).toEqual([]);
  });

  it('is one answer when every lesson is one Generera keeps', () => {
    const all = ruleOf([kept('a', 660, 690), kept('b', 720, 750)]);
    expect(days(all.introducedByProposal([landing('x', 690, 720)], nothing))).toEqual(['7A|1|NO_BREAK']);
    expect(all.introducedOnBoard([landing('x', 690, 720)], nothing)).toEqual(all.introducedBy([landing('x', 690, 720)], nothing));
    expect(all.standingOnBoard()).toEqual(all.standing());
  });

  it('blames a landing for nothing on a board that lacks the break already, and still holds a proposal to what Generera would be refused for', () => {
    // The machine holds the whole window: the class has no break on the board. Its locked 11:00–11:30 leaves Generera the rest, and a landing over 11:30–12:30 takes that.
    const lacking = () => ruleOf([kept('k', 660, 690)], [unkept('a', 660, 750)]);
    expect(days(lacking().standingOnBoard())).toEqual(['7A|1|NO_BREAK']);
    expect(lacking().standing()).toEqual([]);
    expect(lacking().introducedOnBoard([landing('x', 690, 750)], nothing)).toEqual([]);
    expect(days(lacking().introducedByProposal([landing('x', 690, 750)], nothing))).toEqual(['7A|1|NO_BREAK']);
    expect(lacking().introducedByProposal([landing('x', 720, 750)], nothing)).toEqual([]);
  });

  it('asks a lesson of the odd weeks of the week as it stands too, in the periods the läsår is cut into for it', () => {
    const year = { span: { start: '2026-08-17', end: '2026-10-11' }, schoolDays: () => true };
    const odd = ruleOf([kept('a', 660, 690)], [unkept('b', 720, 750)], { year: year as never });
    const found = odd.introducedByProposal([{ ...landing('x', 690, 720), window: { startDate: null, endDate: null, recurrence: 'ODD_WEEKS' } }], nothing);
    expect(found.map((entry) => entry.kind)).toEqual(['NO_BREAK']);
  });

  it('says that the odd and the even weeks are counted together when both are in the window, and only then (g784 LÅG 3)', () => {
    const weeks = (recurrence: 'ODD_WEEKS' | 'EVEN_WEEKS') => ({ recurrence });
    // Each week has 45 minutes free and the two together none: the meal is every week's, so the class has no break.
    const apart = ruleOf([kept('o', 660, 705, weeks('ODD_WEEKS')), kept('e', 705, 750, weeks('EVEN_WEEKS'))]);
    expect(apart.standing().map((entry) => [entry.kind, entry.bothWeeks])).toEqual([['NO_BREAK', true]]);
    // Also when it is the lesson that lands that brings the second sort of week.
    const landed = ruleOf([kept('o', 660, 705, weeks('ODD_WEEKS'))]);
    expect(landed.introducedBy([{ ...landing('x', 705, 750), window: { startDate: null, endDate: null, recurrence: 'EVEN_WEEKS' } }], nothing).map((entry) => entry.bothWeeks)).toEqual([true]);
    // One sort alone, or the other sort outside the window: nothing is counted together, and nothing is said.
    for (const rest of [[kept('e', 705, 750)], [kept('e', 705, 750), kept('f', 780, 840, weeks('EVEN_WEEKS'))], [kept('e', 705, 750, weeks('ODD_WEEKS'))]]) {
      const one = ruleOf([kept('o', 660, 705, weeks('ODD_WEEKS')), ...rest]);
      expect(one.standing().map((entry) => [entry.kind, 'bothWeeks' in entry])).toEqual([['NO_BREAK', false]]);
    }
  });

  it('counts an unkept lesson that lies on the meal the school placed for the class', () => {
    const meals = [{ groupId: '7A', dayOfWeek: 1, startMinutes: 720 }];
    const placed = ruleOf([], [], { meals });
    expect(days(placed.introducedByProposal([landing('x', 720, 750)], nothing))).toEqual(['7A|1|MEAL_ON_LOCK']);
    expect(days(ruleOf([], [unkept('a', 720, 750)], { meals }).standingOnBoard())).toEqual(['7A|1|MEAL_ON_LOCK']);
    expect(ruleOf([], [unkept('a', 720, 750)], { meals }).standing()).toEqual([]);
  });
});
