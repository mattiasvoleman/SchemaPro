import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addDays, dayOf, parseDay } from '../calendar/school-weeks';
import { heldPeriodsOf, yearPeriodsOf, type HeldWindow, type YearPeriods } from '../optimization/year-periods';
import { classesWithoutBreak, ClassLunch, type ClassLunchWorld, type LunchLock } from './class-lunch';

/*
 * Klassens lunchrast PER PERIOD, held to the engine.
 *
 * The oracle (optimization-engine/tests/test_class_lunch_dated_oracle.py) asks the engine's _verify_lunch about 700 small worlds whose locked lessons and placed meals have dates, period by
 * period, class by class and weekday by weekday, and writes __fixtures__/class-lunch-dated-cases.json. This asks the gateway's arithmetic about the same worlds and fails on ANY
 * difference in either direction, and holds three equalities: THE CUT (the periods, their weeks and odd weeks, the week of each period and every entry's mask are the engine
 * oracle's, which the gateway's yearPeriodsOf must make from the dates), THE VERDICT (what the engine refuses, in which period, and for what), and THE SPLIT (a lesson that is split
 * into halves, the same hour and groups, answers as it did whole, week by week; the oracle holds it for the engine, and this for the gateway).
 */

type Window = [number | null, number | null] | null;
interface Cut {
  periods: number;
  weeks: number[];
  odd: number[];
  weekPeriods: Array<number | null>;
  locks: Array<boolean[] | null>;
  meals: Array<boolean[] | null>;
}
interface Verdict {
  cut: Cut;
  expected: Array<[string, number, number, 'NO_BREAK' | 'MEAL_ON_LOCK']>;
  rule: boolean;
}
interface Case extends Verdict {
  window: [number, number, number];
  classes: string[];
  teaching: string[];
  pairs: Array<[string, string]>;
  calendar: { weeks: number; closed: number[] };
  locks: Array<[string[], number, number, number, boolean, Window, boolean]>;
  meals: Array<[string, number, number, Window]>;
  twinLocks?: Case['locks'];
  twinVerdict?: Verdict;
}

const FIXTURE = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'class-lunch-dated-cases.json'), 'utf8')) as { cases: Case[] };
const START = '2026-08-17';
const dayAt = (offset: number): string => dayOf(addDays(parseDay(START), offset));
const held = (window: Window): HeldWindow => ({ startDate: window?.[0] == null ? null : dayAt(window[0]), endDate: window?.[1] == null ? null : dayAt(window[1]) });

/** The cut of the läsår the way the gateway makes it, for the windows of the world's locks and then its meals. */
function cutOf(sample: Case, locks: Case['locks']): YearPeriods | null {
  const year = { startDate: START, endDate: dayAt(sample.calendar.weeks * 7 - 1) };
  const breaks = sample.calendar.closed.map((week) => ({ startDate: parseDay(dayAt(week * 7)), endDate: parseDay(dayAt(week * 7 + 6)), minGradeLevel: null, maxGradeLevel: null }));
  const windows = [...locks.map((lock) => lock[5]), ...sample.meals.map((meal) => meal[3])].map((window) => [held(window)]);
  return yearPeriodsOf(year, windows, { breaks, grades: [7] });
}

function worldOf(sample: Case, locks: Case['locks'], periods: YearPeriods | null): ClassLunchWorld {
  const sharing = new Map<string, string[]>();
  for (const [first, second] of sample.pairs) {
    for (const [owner, other] of [[first, second], [second, first]] as const) {
      const list = sharing.get(owner) ?? [];
      if (!list.includes(other)) list.push(other);
      sharing.set(owner, list);
    }
  }
  const mask = (index: number): boolean[] | undefined => (periods === null ? undefined : (periods.masks[index] ?? undefined));
  return {
    rule: { startMinutes: sample.window[0], endMinutes: sample.window[1], minutes: sample.window[2] },
    eating: new Set(sample.classes),
    sharing,
    ...(periods === null ? {} : { periodCount: periods.weeks.length }),
    locks: locks.map(([groupIds, dayOfWeek, startMinutes, endMinutes, odd], index): LunchLock => {
      // The engine takes a lock of the odd weeks out of a period of only even weeks (heldPeriodsOf), and reads a lock of either parity as the period's.
      const periodsOfLock = heldPeriodsOf(periods, mask(index), odd ? 'ODD_WEEKS' : 'ALL_WEEKS');
      return { groupIds, dayOfWeek, startMinutes, endMinutes, ...(periodsOfLock ? { periods: periodsOfLock } : {}) };
    }),
    meals: sample.meals.map(([groupId, dayOfWeek, startMinutes], index) => {
      const periodsOfMeal = mask(locks.length + index);
      return { groupId, dayOfWeek, startMinutes, ...(periodsOfMeal ? { periods: periodsOfMeal } : {}) };
    }),
  };
}

const keyOf = (row: readonly [string, number, number, string]): string => `${row[0]}|${row[1]}|${row[2]}|${row[3]}`;
const rowsOf = (world: ClassLunchWorld): Array<[string, number, number, 'NO_BREAK' | 'MEAL_ON_LOCK']> =>
  classesWithoutBreak(world).map((entry) => [entry.classId, entry.dayOfWeek, entry.period ?? -1, entry.kind]);

/** What a verdict says of each school week of the läsår, whatever the cut that said it: (week, class, weekday, kind). */
function weeksAnswer(sample: Case, rows: ReadonlyArray<readonly [string, number, number, string]>, weekPeriods: ReadonlyArray<number | null>, periods: number): Set<string> {
  const out = new Set<string>();
  for (const [klass, day, period, kind] of rows) {
    const weeks = periods <= 1 ? [...Array(sample.calendar.weeks).keys()].filter((week) => !sample.calendar.closed.includes(week)) : weekPeriods.flatMap((held, week) => (held === period ? [week] : []));
    for (const week of weeks) out.add(`${week}|${klass}|${day}|${kind}`);
  }
  return out;
}

describe('the cut of the läsår, asked of the oracle\'s worlds: dates to periods', () => {
  it('is the oracle\'s in every world: the same periods, weeks, odd weeks, week of each period and mask of every lock and meal', () => {
    const differing: string[] = [];
    FIXTURE.cases.forEach((sample, index) => {
      const periods = cutOf(sample, sample.locks);
      const fixture = sample.cut;
      if (fixture.periods <= 1) {
        if (periods !== null) differing.push(`#${index}: the engine's oracle has no periods, the gateway has ${periods.weeks.length}`);
        return;
      }
      if (periods === null) return void differing.push(`#${index}: the oracle has ${fixture.periods} periods, the gateway none`);
      const ours = { weeks: periods.weeks, odd: periods.oddWeeks, weekPeriods: periods.weekPeriods, masks: periods.masks.map((mask) => mask ?? null) };
      const theirs = { weeks: fixture.weeks, odd: fixture.odd, weekPeriods: fixture.weekPeriods, masks: [...fixture.locks, ...fixture.meals] };
      if (JSON.stringify(ours) !== JSON.stringify(theirs)) differing.push(`#${index}: ${JSON.stringify(ours)} against ${JSON.stringify(theirs)}`);
    });
    expect(differing.slice(0, 3)).toEqual([]);
    expect(differing).toHaveLength(0);
  });
});

describe('the engine\'s refusal of a class with no lunch break, period by period, asked of the oracle\'s dated worlds', () => {
  it('holds 700 worlds and says what the engine says of every class, weekday and period, no more and no less', () => {
    expect(FIXTURE.cases).toHaveLength(700);
    const differing: string[] = [];
    FIXTURE.cases.forEach((sample, index) => {
      const ours = rowsOf(worldOf(sample, sample.locks, cutOf(sample, sample.locks))).map(keyOf);
      const theirs = sample.expected.map(keyOf);
      if ([...ours].sort().join(',') !== [...theirs].sort().join(',')) differing.push(`#${index}: this says ${ours.join(' ') || 'none'}, the engine says ${theirs.join(' ') || 'none'}`);
    });
    expect(differing.slice(0, 5)).toEqual([]);
    expect(differing).toHaveLength(0);
  });

  it('is asked something that tells periods apart: classes refused in some periods and not in others, lov weeks, odd-week locks, dated meals and splits', () => {
    const periodic = FIXTURE.cases.filter((sample) => sample.cut.periods > 1);
    expect(periodic.length).toBeGreaterThan(400);
    let mixed = 0;
    for (const sample of periodic) {
      for (const klass of sample.classes) {
        for (const day of [1, 2]) {
          const heldIn = new Set(sample.expected.filter((row) => row[0] === klass && row[1] === day).map((row) => row[2]));
          if (heldIn.size > 0 && heldIn.size < sample.cut.periods) mixed += 1;
        }
      }
    }
    expect(mixed).toBeGreaterThan(150);
    expect(periodic.filter((sample) => sample.locks.some((lock) => lock[4] && lock[5] !== null)).length).toBeGreaterThan(80);
    expect(periodic.filter((sample) => sample.meals.some((meal) => meal[3] !== null)).length).toBeGreaterThan(60);
    expect(periodic.filter((sample) => sample.calendar.closed.length > 0).length).toBeGreaterThan(150);
    expect(FIXTURE.cases.filter((sample) => sample.locks.some((lock) => lock[6])).length).toBeGreaterThan(150);
    const kinds = FIXTURE.cases.flatMap((sample) => sample.expected.map((row) => row[3]));
    expect(kinds.filter((kind) => kind === 'NO_BREAK').length).toBeGreaterThan(500);
    expect(kinds.filter((kind) => kind === 'MEAL_ON_LOCK').length).toBeGreaterThan(30);
  });
});

describe('a split or a merge never changes the answer', () => {
  const twins = FIXTURE.cases.filter((sample) => sample.twinVerdict !== undefined && sample.twinLocks !== undefined);

  it('is held by the oracle for 100 worlds and more: the engine says the same of a lesson split in two or three halves as of the lesson whole, week by week', () => {
    expect(twins.length).toBeGreaterThan(100);
    for (const sample of twins) {
      if (sample.rule) continue;
      const twin = sample.twinVerdict!;
      expect(weeksAnswer(sample, twin.expected, twin.cut.weekPeriods, twin.cut.periods)).toEqual(weeksAnswer(sample, sample.expected, sample.cut.weekPeriods, sample.cut.periods));
    }
  });

  it('is held by this arithmetic too, over each world\'s own cut: the split world and the whole world answer alike week by week', () => {
    for (const sample of twins) {
      if (sample.rule) continue;
      const splitPeriods = cutOf(sample, sample.locks);
      const wholePeriods = cutOf(sample, sample.twinLocks!);
      const split = weeksAnswer(sample, rowsOf(worldOf(sample, sample.locks, splitPeriods)), splitPeriods?.weekPeriods ?? [], splitPeriods?.weeks.length ?? 1);
      const whole = weeksAnswer(sample, rowsOf(worldOf(sample, sample.twinLocks!, wholePeriods)), wholePeriods?.weekPeriods ?? [], wholePeriods?.weeks.length ?? 1);
      expect(split).toEqual(whole);
    }
  });
});

describe('what a landing introduces, in each period', () => {
  /** The landing is taken out of the world and put back: what it introduces is what the world says with it and not without it, in the periods it holds in and only there. */
  it('is exactly the difference between the world with the lock and the world without it, for every lock of every world, in every period', () => {
    let asked = 0;
    for (const sample of FIXTURE.cases) {
      const periods = cutOf(sample, sample.locks);
      const full = worldOf(sample, sample.locks, periods);
      if (full.locks.length === 0) continue;
      const withLock = new Set(rowsOf(full).map(keyOf));
      // Every third lock keeps the run short; all of them are asked in the worlds with periods.
      full.locks.forEach((landing, index) => {
        if (periods === null && index % 3 !== 0) return;
        const without: ClassLunchWorld = { ...full, locks: full.locks.filter((_lock, other) => other !== index) };
        const before = new Set(rowsOf(without).map(keyOf));
        const introduced = new ClassLunch(without).introducedBy([landing]).map((entry) => keyOf([entry.classId, entry.dayOfWeek, entry.period ?? -1, entry.kind]));
        const expected = [...withLock].filter((row) => !before.has(row));
        expect([...introduced].sort()).toEqual([...expected].sort());
        asked += 1;
      });
    }
    expect(asked).toBeGreaterThan(2000);
  });

  it('asks a landing of the autumn nothing of the spring: it holds in its own periods and takes the break of a class in no other', () => {
    // 7A eats 30 minutes in 11:00-12:30 on Mondays. A lock 11:00-11:45 runs all year; a lesson 11:45-12:30 would take the last start, but only in the autumn (period 0 of two).
    const world: ClassLunchWorld = {
      rule: { startMinutes: 660, endMinutes: 750, minutes: 30 },
      eating: new Set(['7A']),
      sharing: new Map(),
      periodCount: 2,
      locks: [{ groupIds: ['7A'], dayOfWeek: 1, startMinutes: 660, endMinutes: 705 }],
      meals: [],
    };
    const autumn: LunchLock = { groupIds: ['7A'], dayOfWeek: 1, startMinutes: 705, endMinutes: 750, periods: [true, false] };
    expect(new ClassLunch(world).introducedBy([autumn])).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'NO_BREAK', period: 0 }]);
    // The same lesson dated to the whole year takes it in both; one that runs in neither is asked in none.
    expect(new ClassLunch(world).introducedBy([{ ...autumn, periods: [true, true] }]).map((entry) => entry.period)).toEqual([0, 1]);
    expect(new ClassLunch(world).introducedBy([{ ...autumn, periods: [false, false] }])).toEqual([]);
  });

  it('does not blame a landing for a period in which the class already had no break (låt stå), and blames it for the periods that had one', () => {
    const world: ClassLunchWorld = {
      rule: { startMinutes: 660, endMinutes: 750, minutes: 30 },
      eating: new Set(['7A']),
      sharing: new Map(),
      periodCount: 2,
      locks: [
        { groupIds: ['7A'], dayOfWeek: 1, startMinutes: 660, endMinutes: 705 },
        // In the spring only: a lock that already leaves the class no break there.
        { groupIds: ['7A'], dayOfWeek: 1, startMinutes: 705, endMinutes: 750, periods: [false, true] },
      ],
      meals: [],
    };
    const everyWeek: LunchLock = { groupIds: ['7A'], dayOfWeek: 1, startMinutes: 705, endMinutes: 735 };
    expect(new ClassLunch(world).withoutBreak()).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'NO_BREAK', period: 1 }]);
    expect(new ClassLunch(world).introducedBy([everyWeek])).toEqual([{ classId: '7A', dayOfWeek: 1, kind: 'NO_BREAK', period: 0 }]);
  });

  it('holds a placed meal for the periods it is placed for, and lets it rescue the day only there', () => {
    const world: ClassLunchWorld = {
      rule: { startMinutes: 660, endMinutes: 750, minutes: 30 },
      eating: new Set(['7A']),
      sharing: new Map(),
      periodCount: 2,
      locks: [
        { groupIds: ['7A'], dayOfWeek: 1, startMinutes: 660, endMinutes: 705 },
        { groupIds: ['7A'], dayOfWeek: 1, startMinutes: 705, endMinutes: 750 },
      ],
      // A meal at 12:00 for the autumn: it lies on the second lock (the engine's LUNCH_PLACEMENT_COLLIDES) there, and in the spring the class has no meal and no break.
      meals: [{ groupId: '7A', dayOfWeek: 1, startMinutes: 720, periods: [true, false] }],
    };
    expect(new ClassLunch(world).withoutBreak()).toEqual([
      { classId: '7A', dayOfWeek: 1, kind: 'MEAL_ON_LOCK', period: 0 },
      { classId: '7A', dayOfWeek: 1, kind: 'NO_BREAK', period: 1 },
    ]);
  });

  it('refuses a mask that is not as long as the world has periods: a bug of the caller, not a lesson that runs everywhere', () => {
    const world: ClassLunchWorld = { rule: { startMinutes: 660, endMinutes: 750, minutes: 30 }, eating: new Set(['7A']), sharing: new Map(), periodCount: 3, locks: [{ groupIds: ['7A'], dayOfWeek: 1, startMinutes: 660, endMinutes: 705, periods: [true, false] }], meals: [] };
    expect(() => new ClassLunch(world)).toThrow('runs in 2 periods');
  });
});
