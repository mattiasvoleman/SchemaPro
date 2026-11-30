import { addDays as addDaysDate, dayOf, parseDay, weeksOfYear, weeksWithSchool } from '../calendar/school-weeks';
import { heldPeriodsOf, yearPeriodsOf, type HeldWindow, type YearPeriods } from './year-periods';

/*
 * yearPeriodsOf on a SUBSET of the entries says the same of each of them as on all of them (E7a, lunchdomaren och datum).
 *
 * The engine is sent the läsår cut by EVERY dated entry of the payload (posts, locks, meals); the class lunch judge asks what the engine asks of the locks and meals that reach one
 * class on one weekday, and cuts the läsår by those alone (a lunch question is not a payload: the judge does not read the school's posts). The two cuts are not the same cut, so what
 * the judge may rely on is this: for every week WITH SCHOOL, and every entry of the subset, "does the entry run in this week?" has the same answer from the cut of the subset, from the cut
 * of all the entries, and from the windows themselves (a week is Monday to Sunday; an entry runs in a week it has a day in; an entry that has a day in no week of the läsår, or whose dates
 * run the wrong way, runs in every week). Two entries meet in a week exactly when both run in it, so what meets is the same answer.
 *
 * WHAT IT DOES NOT SAY, and the manual says: a week with no school (a lov) is a week of the cut only when an entry lies in it and in no week with school (a lovskola). The cut of the
 * subset keeps the lov weeks the subset's entries keep, the cut of all the entries those of every entry, so a lov week that only an entry OUTSIDE the subset keeps (and in which two
 * entries of the subset meet that meet in no week with school) is a week the engine asks and the judge does not. The last test is that case, written out.
 */

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const iso = (date: Date): string => dayOf(date);
const addDays = (day: string, count: number): string => iso(addDaysDate(parseDay(day), count));

/** Whether a window has a day in a week (the cut's own rule: ISO days compare as text). */
const touches = (window: HeldWindow, week: { monday: string; sunday: string }): boolean =>
  (window.startDate === null || window.startDate <= week.sunday) && (window.endDate === null || window.endDate >= week.monday);

interface World {
  year: { startDate: string; endDate: string };
  breaks: Array<{ startDate: Date; endDate: Date; minGradeLevel: null; maxGradeLevel: null }>;
  windows: HeldWindow[];
}

/** Whether the entry runs in a week as a cut says it (entry `index` of the entries the cut was made of); every week for a cut that is null. */
function runsIn(cut: YearPeriods | null, index: number, week: number): boolean {
  if (cut === null) return true;
  const period = cut.weekPeriods[week];
  if (period === null || period === undefined) throw new Error('asked of a week that is no week of the cut');
  const mask = cut.masks[index];
  return mask === undefined ? true : mask[period]!;
}

function worldOf(next: () => number): World {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
  // A läsår of eight to forty weeks that starts on any weekday (the production's starts on a Saturday).
  const startDate = addDays('2026-08-10', Math.floor(next() * 14));
  const endDate = addDays(startDate, 7 * (8 + Math.floor(next() * 33)) + Math.floor(next() * 7));
  const anyDay = (): string => addDays(startDate, Math.floor(next() * (Math.round((parseDay(endDate).getTime() - parseDay(startDate).getTime()) / 86_400_000) + 20)) - 10);
  const breaks = Array.from({ length: Math.floor(next() * 4) }, () => {
    const from = anyDay();
    // A lov of a day to ten days: some close a whole week, some a part of one.
    return { startDate: parseDay(from), endDate: parseDay(addDays(from, Math.floor(next() * 10))), minGradeLevel: null, maxGradeLevel: null };
  });
  const windows = Array.from({ length: 2 + Math.floor(next() * 8) }, (): HeldWindow => {
    const kind = next();
    if (kind < 0.2) return { startDate: null, endDate: null };
    if (kind < 0.4) return { startDate: null, endDate: anyDay() };
    if (kind < 0.6) return { startDate: anyDay(), endDate: null };
    const from = anyDay();
    // A stretch of a day to a term, now and then the wrong way round and now and then outside the läsår.
    return { startDate: from, endDate: addDays(from, Math.floor(next() * pick([4, 12, 60, 120])) - (next() < 0.1 ? 30 : 0)) };
  });
  return { year: { startDate, endDate }, breaks, windows };
}

const cutOf = (world: World, windows: readonly HeldWindow[]): YearPeriods | null =>
  yearPeriodsOf(world.year, windows.map((window) => [window]), { breaks: world.breaks, grades: [7] });

describe('yearPeriodsOf over a subset of the entries', () => {
  it('says of each entry of the subset in each week with school what it says of all the entries, and what the windows say: 3,000 random läsår', () => {
    const next = random(20261201);
    const seen = { worlds: 0, periodic: 0, subNull: 0, fullNull: 0, subNullFullNot: 0, closedWeeks: 0, wrongWay: 0, neverMeet: 0 };
    for (let round = 0; round < 3000; round += 1) {
      const world = worldOf(next);
      const weeks = weeksOfYear(world.year);
      const school = weeksWithSchool(world.year, { breaks: world.breaks, grades: [7] });
      const full = cutOf(world, world.windows);
      // A random subset (every entry in it with probability a half; never empty).
      const chosen = world.windows.map((_window, index) => index).filter(() => next() < 0.5);
      if (chosen.length === 0) chosen.push(Math.floor(next() * world.windows.length));
      const sub = cutOf(world, chosen.map((index) => world.windows[index]!));
      seen.worlds += 1;
      if (full !== null) seen.periodic += 1;
      if (sub === null) seen.subNull += 1;
      if (full === null) seen.fullNull += 1;
      if (sub === null && full !== null) seen.subNullFullNot += 1;
      if (school.some((has) => !has)) seen.closedWeeks += 1;
      // A subset that tells weeks apart is a set of entries that tell weeks apart: the whole cut is not null where the subset's is not.
      if (sub !== null) expect(full).not.toBeNull();
      let anyMeeting = false;
      weeks.forEach((week, index) => {
        if (!school[index]) return;
        chosen.forEach((entry, position) => {
          const window = world.windows[entry]!;
          const inYear = weeks.some((other) => touches(window, other));
          const truth = touches(window, week) || !inYear;
          if (window.startDate !== null && window.endDate !== null && window.startDate > window.endDate) seen.wrongWay += 1;
          const ofAll = runsIn(full, entry, index);
          const ofSubset = runsIn(sub, position, index);
          if (ofAll !== truth || ofSubset !== truth) {
            throw new Error(`world ${round}, week ${index} (${week.monday}), entry ${entry} ${JSON.stringify(window)}: the windows say ${truth}, all entries ${ofAll}, the subset ${ofSubset}`);
          }
        });
        // Two entries of the subset that run in the week meet in it.
        const running = chosen.filter((entry) => runsIn(full, entry, index));
        if (running.length > 1) anyMeeting = true;
      });
      if (!anyMeeting && chosen.length > 1) seen.neverMeet += 1;
    }
    // The worlds are not a run of easy ones.
    expect(seen.periodic).toBeGreaterThan(2000);
    expect(seen.subNull).toBeGreaterThan(100);
    expect(seen.subNullFullNot).toBeGreaterThan(50);
    expect(seen.closedWeeks).toBeGreaterThan(1000);
    expect(seen.wrongWay).toBeGreaterThan(50);
    expect(seen.neverMeet).toBeGreaterThan(50);
    expect(seen.fullNull).toBeGreaterThan(30);
  });

  describe('the cases that were asked for by name', () => {
    const year = { startDate: '2026-08-17', endDate: '2026-11-08' }; // twelve whole weeks from a Monday
    const autumnLov = { startDate: parseDay('2026-09-21'), endDate: parseDay('2026-09-25'), minGradeLevel: null, maxGradeLevel: null }; // the week of the 21st is a lov
    const sd = { breaks: [autumnLov], grades: [7] };
    const all: HeldWindow = { startDate: null, endDate: null };
    const win = (startDate: string | null, endDate: string | null): HeldWindow => ({ startDate, endDate });
    const cut = (windows: HeldWindow[], schoolDays = sd) => yearPeriodsOf(year, windows.map((window) => [window]), schoolDays);

    it('is null for the subset and not for all the entries: the entries of the subset run everywhere, and say so', () => {
      const entries = [all, win('2026-08-17', '2026-09-11')];
      expect(cut([entries[0]!])).toBeNull();
      expect(cut(entries)).not.toBeNull();
      // The undated entry runs in every week with school, from the subset's cut (null) and from all the entries' (no mask).
      const full = cut(entries)!;
      expect(full.masks[0]).toBeUndefined();
    });

    it('never has a whole cut that is null where the subset\'s is not: a cut that tells weeks apart is a cut of entries that do', () => {
      const entries = [win('2026-08-17', '2026-09-04'), all, win('2026-09-28', null)];
      expect(cut([entries[0]!])).not.toBeNull();
      expect(cut(entries)).not.toBeNull();
    });

    it('reads a lesson that ends on a Tuesday and one that starts on the Wednesday of the same week as meeting in it, in the subset as in all', () => {
      const ends = win('2026-08-17', '2026-09-01'); // Tuesday the 1st
      const starts = win('2026-09-02', '2026-10-30'); // Wednesday the 2nd, the same week
      const other = win('2026-10-12', '2026-10-16');
      for (const entries of [[ends, starts], [ends, starts, other]]) {
        const periods = cut(entries)!;
        const week = 2; // the week of the 31st of August: 2026-08-31 .. 2026-09-06
        const period = periods.weekPeriods[week]!;
        expect(periods.masks[0]![period]).toBe(true);
        expect(periods.masks[1]![period]).toBe(true);
      }
    });

    it('does not run an entry in a lov week, whether it was cut with others or alone, and keeps no lov week for an entry that has school weeks', () => {
      const lessonOverLov = win('2026-09-14', '2026-09-30'); // the lov week 5 (09-21..09-27) inside it, and school weeks around it
      const periods = cut([lessonOverLov, win('2026-09-14', '2026-09-18')])!;
      expect(periods.weekPeriods[5]).toBeNull();
      // An entry that runs in every week with school and has the lov inside it tells no two weeks of school apart, and keeps no lov week: the cut is none.
      expect(cut([win('2026-08-10', '2026-12-01')])).toBeNull();
    });

    it('keeps the week of a post that lies in a lov alone (a lovskola), and so asks that week of every entry that reaches it', () => {
      const lovskola = win('2026-09-22', '2026-09-24');
      const periods = cut([lovskola, all])!;
      expect(periods.weekPeriods[5]).not.toBeNull();
      expect(periods.masks[0]![periods.weekPeriods[5]!]).toBe(true);
    });

    it('gives a lesson that has a day in no week of the läsår every week, as the engine reads it, from the subset and from all', () => {
      const before = win('2025-01-01', '2025-06-01');
      const entries = [before, win('2026-08-17', '2026-09-11')];
      const full = cut(entries)!;
      expect(full.masks[0]).toBeUndefined();
      expect(cut([before])).toBeNull();
    });

    it('is the case the manual writes down: a lov week that an entry OUTSIDE the subset keeps, in which two entries of the subset meet that meet in no school week', () => {
      // y ends on the Sunday of the lov week 5 and z starts on the Monday of the lov week: they meet in no week with school (y ends the week before the lov's school week, z starts after) ...
      const y = win('2026-09-14', '2026-09-23'); // week 4 and the first days of the lov week 5
      const z = win('2026-09-24', '2026-10-09'); // the last days of the lov week 5 and weeks 6 and 7
      const lovskola = win('2026-09-25', '2026-09-25'); // x: a day in the lov week and in no week with school
      const withX = cut([y, z, lovskola])!;
      const without = cut([y, z])!;
      // The whole set keeps week 5 (x lies in it alone) and in it y and z both run; the subset has no such week.
      const week = 5;
      expect(withX.weekPeriods[week]).not.toBeNull();
      expect(withX.masks[0]![withX.weekPeriods[week]!]).toBe(true);
      expect(withX.masks[1]![withX.weekPeriods[week]!]).toBe(true);
      expect(without.weekPeriods[week]).toBeNull();
      // In every week with school the two answers are the same, which is all the judge relies on.
      weeksOfYear(year).forEach((_w, index) => {
        if (index === week) return;
        for (const [entry, position] of [[0, 0], [1, 1]] as const) expect(runsIn(withX, entry, index)).toBe(runsIn(without, position, index));
      });
    });
  });
});

describe('heldPeriodsOf: the engine takes an entry of one parity out of a period that has none of it', () => {
  const periods = { weeks: [3, 1, 2], oddWeeks: [2, 0, 1] }; // [odd+even, one even week, one odd and one even]
  it('leaves an entry of every week, and a year with no cut, as they are', () => {
    expect(heldPeriodsOf(periods, [true, true, true], 'ALL_WEEKS')).toEqual([true, true, true]);
    expect(heldPeriodsOf(periods, undefined, undefined)).toBeUndefined();
    expect(heldPeriodsOf(null, [true, false], 'ODD_WEEKS')).toEqual([true, false]);
  });
  it('takes the period of one even week out of an entry of the odd weeks, and gives an entry with no mask one', () => {
    expect(heldPeriodsOf(periods, [true, true, true], 'ODD_WEEKS')).toEqual([true, false, true]);
    expect(heldPeriodsOf(periods, undefined, 'ODD_WEEKS')).toEqual([true, false, true]);
    expect(heldPeriodsOf(periods, [true, true, true], 'EVEN_WEEKS')).toEqual([true, true, true]);
  });
  it('leaves an entry that would be left with no period as it was (a mask of nothing is no mask)', () => {
    expect(heldPeriodsOf(periods, [false, true, false], 'ODD_WEEKS')).toEqual([false, true, false]);
  });
  it('leaves a mask alone when every period has a week of the parity', () => {
    expect(heldPeriodsOf({ weeks: [3, 2], oddWeeks: [2, 1] }, [true, false], 'ODD_WEEKS')).toEqual([true, false]);
  });
});
