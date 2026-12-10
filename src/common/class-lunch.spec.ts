import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { breaksIntroducedBy, classesReachedBy, classesWithoutBreak, type ClassLunchWorld, type LunchLock } from './class-lunch';

/*
 * Klassens lunchrast i elevrymden, held to the engine.
 *
 * The oracle (optimization-engine/tests/test_class_lunch_oracle.py) asks the engine's _verify_lunch about 2,500 small worlds, class by class and weekday by weekday, and writes
 * __fixtures__/class-lunch-cases.json. The first describe asks the gateway's arithmetic about the same worlds and fails on ANY difference, in either direction: a class the
 * engine would refuse that this lets through is a week Generera refuses after a hand move said yes, and a class this refuses that the engine accepts is a move the school is
 * refused for nothing. The second describe holds what the judge asks of it (what a landing introduces) to cases written by hand.
 */

interface Case {
  window: [number, number, number];
  classes: string[];
  teaching: string[];
  pairs: Array<[string, string]>;
  locks: Array<[string[], number, number, number, boolean]>;
  meals: Array<[string, number, number]>;
  expected: Array<[string, number, 'NO_BREAK' | 'MEAL_ON_LOCK']>;
  /** The engine's first refusal of the whole world; ['-', 0, 'RULE'] when it refuses the lunch rule itself by name before it reads a lesson. */
  first: [string, number, 'NO_BREAK' | 'MEAL_ON_LOCK' | 'RULE'] | null;
}

const FIXTURE = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'class-lunch-cases.json'), 'utf8')) as { cases: Case[] };

function worldOf(sample: Case): ClassLunchWorld {
  const sharing = new Map<string, string[]>();
  for (const [first, second] of sample.pairs) {
    for (const [owner, other] of [[first, second], [second, first]] as const) {
      const list = sharing.get(owner) ?? [];
      if (!list.includes(other)) list.push(other);
      sharing.set(owner, list);
    }
  }
  return {
    rule: { startMinutes: sample.window[0], endMinutes: sample.window[1], minutes: sample.window[2] },
    eating: new Set(sample.classes),
    sharing,
    // A lock of the odd weeks or the even is read as every week's: the meal is every week's.
    locks: sample.locks.map(([groupIds, dayOfWeek, startMinutes, endMinutes]) => ({ groupIds, dayOfWeek, startMinutes, endMinutes })),
    meals: sample.meals.map(([groupId, dayOfWeek, startMinutes]) => ({ groupId, dayOfWeek, startMinutes })),
  };
}

const keyOf = (row: readonly [string, number, string]): string => `${row[0]}|${row[1]}|${row[2]}`;

describe('the engine\'s refusal of a class with no lunch break, asked of the oracle\'s worlds', () => {
  it('holds 2,500 worlds and says what the engine says of every class and weekday, no more and no less', () => {
    expect(FIXTURE.cases).toHaveLength(2500);
    const differing: string[] = [];
    FIXTURE.cases.forEach((sample, index) => {
      const ours = classesWithoutBreak(worldOf(sample)).map((entry) => keyOf([entry.classId, entry.dayOfWeek, entry.kind]));
      const theirs = sample.expected.map(keyOf);
      if ([...ours].sort().join(',') !== [...theirs].sort().join(',')) differing.push(`#${index}: this says ${ours.join(' ') || 'none'}, the engine says ${theirs.join(' ') || 'none'}`);
    });
    expect(differing.slice(0, 5)).toEqual([]);
    expect(differing).toHaveLength(0);
  });

  it('refuses a world exactly when the engine does, and the class the engine names first is one this names', () => {
    for (const sample of FIXTURE.cases) {
      const ours = classesWithoutBreak(worldOf(sample));
      // A rule the engine refuses by name is no week it reads: nothing is said of the classes.
      expect(ours.length === 0).toBe(sample.first === null || sample.first[2] === 'RULE');
      if (sample.first !== null && sample.first[2] !== 'RULE') expect(ours.map((entry) => keyOf([entry.classId, entry.dayOfWeek, entry.kind]))).toContain(keyOf(sample.first));
    }
  });

  it('is not asked something easy: the worlds hold both arms, a teaching group that takes a class\'s break, a lock of two classes and a lock off the grid', () => {
    const kinds = FIXTURE.cases.flatMap((sample) => sample.expected.map((row) => row[2]));
    expect(kinds.filter((kind) => kind === 'NO_BREAK').length).toBeGreaterThan(2000);
    expect(kinds.filter((kind) => kind === 'MEAL_ON_LOCK').length).toBeGreaterThan(300);
    expect(FIXTURE.cases.filter((sample) => sample.expected.length === 0).length).toBeGreaterThan(500);
    expect(FIXTURE.cases.filter((sample) => sample.locks.some((lock) => lock[0].length > 1)).length).toBeGreaterThan(300);
    expect(FIXTURE.cases.filter((sample) => sample.locks.some((lock) => lock[2] % 5 !== 0 || lock[3] % 5 !== 0)).length).toBeGreaterThan(300);
    expect(FIXTURE.cases.filter((sample) => sample.locks.some((lock) => lock[4])).length).toBeGreaterThan(300);
    expect(FIXTURE.cases.filter((sample) => sample.first?.[2] === 'RULE').length).toBeGreaterThan(50);
    expect(FIXTURE.cases.filter((sample) => sample.locks.some((lock) => lock[1] > 5)).length).toBeGreaterThan(400);
    // A class refused though no lock names it: the nivågrupp's lock took its break.
    const throughTeachingGroup = FIXTURE.cases.filter((sample) =>
      sample.expected.some(([klass, day, kind]) => kind === 'NO_BREAK' && !sample.locks.some((lock) => lock[1] === day && lock[0].includes(klass))),
    );
    expect(throughTeachingGroup.length).toBeGreaterThan(100);
  });
});

describe('the corridor after a locked lesson (F1, g681)', () => {
  /** 7A eats 30 minutes in 11:00-12:00, and a lesson of 7A runs until 11:30 on Monday. */
  const world = (corridorMinutes?: number): ClassLunchWorld => ({
    rule: { startMinutes: 660, endMinutes: 720, minutes: 30 },
    eating: new Set(['7A']),
    sharing: new Map(),
    locks: [{ groupIds: ['7A'], dayOfWeek: 1, startMinutes: 600, endMinutes: 690, ...(corridorMinutes === undefined ? {} : { corridorMinutes }) }],
    meals: [],
  });

  it('takes the break\u2019s first start after the lesson, so that a window with room for one lunch there has none', () => {
    expect(classesWithoutBreak(world())).toEqual([]);
    expect(classesWithoutBreak(world(5))).toMatchObject([{ classId: '7A', dayOfWeek: 1, kind: 'NO_BREAK' }]);
  });
});

describe('what a landing introduces', () => {
  // 7A and 7B eat 30 minutes in 11:00-12:30; N is a nivågrupp of pupils of both; A is a class with no pupils shared.
  const base = (locks: LunchLock[], extra: Partial<ClassLunchWorld> = {}): ClassLunchWorld => ({
    rule: { startMinutes: 660, endMinutes: 750, minutes: 30 },
    eating: new Set(['7A', '7B']),
    sharing: new Map([
      ['7A', ['N']],
      ['7B', ['N']],
      ['N', ['7A', '7B']],
    ]),
    locks,
    meals: [],
    ...extra,
  });
  const lock = (groupIds: string[], start: number, end: number, dayOfWeek = 1): LunchLock => ({ groupIds, dayOfWeek, startMinutes: start, endMinutes: end });

  it('says no to a nivågrupp lesson that takes the last 30 minutes of both classes, which the class\'s own groups never saw', () => {
    // 7A has a lesson 11:00-12:00; the break can still start at 12:00 (to 12:30). N 12:00-13:00 takes it from 7A and from 7B (whose 11:00-12:00 lesson is a locked one too).
    const world = base([lock(['7A'], 660, 720), lock(['7B'], 660, 720)]);
    expect(classesWithoutBreak(world)).toEqual([]);
    expect(breaksIntroducedBy(world, lock(['N'], 720, 780))).toEqual([
      { classId: '7A', dayOfWeek: 1, kind: 'NO_BREAK' },
      { classId: '7B', dayOfWeek: 1, kind: 'NO_BREAK' },
    ]);
  });

  it('says yes to a landing that leaves each class a start, and to a landing on another weekday', () => {
    const world = base([lock(['7A'], 660, 720)]);
    expect(breaksIntroducedBy(world, lock(['N'], 690, 720))).toEqual([]);
    expect(breaksIntroducedBy(world, lock(['N'], 720, 780, 2))).toEqual([]);
  });

  it('does not blame a landing for a class that already has no break that day', () => {
    const world = base([lock(['7A'], 660, 720), lock(['7A'], 720, 780)]);
    expect(classesWithoutBreak(world)).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'NO_BREAK' }]);
    expect(breaksIntroducedBy(world, lock(['N'], 660, 690))).toEqual([]);
  });

  it('says no to a lesson that lies on a meal the school placed, in the pupils\' space too, and a placed meal rescues the day from the arithmetic', () => {
    const world = base([lock(['7A'], 660, 720)], { meals: [{ groupId: '7A', dayOfWeek: 1, startMinutes: 720 }] });
    expect(breaksIntroducedBy(world, lock(['N'], 700, 760))).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'MEAL_ON_LOCK' }]);
    // The placed meal pins the day: a landing that would leave no free start is not a refusal of the break, the meal stands where it was placed.
    expect(breaksIntroducedBy(world, lock(['N'], 720, 750))).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'MEAL_ON_LOCK' }]);
    expect(classesWithoutBreak(world)).toEqual([]);
  });

  it('rounds a lock outward to the engine\'s five-minute grid, as the engine does', () => {
    // 11:00-11:58 and 12:02-12:30 leave 11:58-12:02: four minutes, no break; as does a lock to 11:58 with the next from 12:01.
    const world = base([lock(['7A'], 660, 718), lock(['7A'], 722, 750)]);
    expect(classesWithoutBreak(world)).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'NO_BREAK' }]);
  });

  it('reads no rule that the engine would refuse by name: a window shorter than the break, a break off the grid, a window that ends with the day', () => {
    const locks = [lock(['7A'], 660, 750)];
    expect(classesWithoutBreak({ ...base(locks), rule: { startMinutes: 660, endMinutes: 680, minutes: 30 } })).toEqual([]);
    expect(classesWithoutBreak({ ...base(locks), rule: { startMinutes: 660, endMinutes: 750, minutes: 32 } })).toEqual([]);
    expect(classesWithoutBreak({ ...base(locks), rule: { startMinutes: 660, endMinutes: 1080, minutes: 30 } })).toEqual([]);
    expect(classesWithoutBreak({ ...base(locks), rule: { startMinutes: 663, endMinutes: 750, minutes: 30 } })).toEqual([]);
  });

  it('names the classes a group reaches: itself when it eats, the classes that share a pupil with it, and nothing for a group no class shares', () => {
    const world = base([]);
    expect(classesReachedBy(world, ['N']).sort()).toEqual(['7A', '7B']);
    expect(classesReachedBy(world, ['7A'])).toEqual(['7A']);
    expect(classesReachedBy(world, ['X'])).toEqual([]);
  });
});
