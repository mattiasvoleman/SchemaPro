import type { LessonRecurrence } from '@prisma/client';
import * as weeks from './lesson-weeks';
import { runsOnDay, schoolWeeksOfYear, type LessonWindow, type YearDays } from './lesson-weeks';
import { runsOn } from './lesson-recurrence';
import { addDays, dayOf, parseDay } from './school-weeks';

/*
 * E6, Veckor på brädet: a lesson's weeks cut in two (or three) and put together again.
 *
 * The two properties of the phase's Klart:
 *   (a) over läsår that start on a Saturday, a Sunday, a Monday, a Tuesday and a Wednesday, in a year of 52 ISO weeks and in one of 53 (two odd weeks in a row),
 *       the halves run exactly on the days the lesson ran on: no day twice, none lost;
 *   (b) splitting and merging gives back the lesson one began with.
 * Each is held to the server's own `runsOn` (lesson-recurrence.ts), day by day, and not to a count worked out beside it.
 */

/** The lesson's weekday for the cases below that do not say one: a Monday lesson (E6-2: the weekday is obligatory, so a case that is about the weeks and not the day names none). */
const MONDAY = 1;
const splitWindow = (window: LessonWindow, year: YearDays, from: string, to?: string | null) => weeks.splitWindow(window, year, from, to ?? null, MONDAY);
const mergeWindows = (a: LessonWindow, b: LessonWindow, year: YearDays) => weeks.mergeWindows(a, b, year, MONDAY);
const runsInYear = (window: LessonWindow, year: YearDays, within?: { from: string; to: string }) => weeks.runsInYear(window, year, within, MONDAY);

const RECURRENCES: LessonRecurrence[] = ['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'];

/** A läsår from the 15th to the 19th of August (Saturday to Wednesday in both 2020 and 2026: both Augusts start the same way), ending on a Friday or on a Monday. */
const yearOf = (startYear: number, startDay: number, endDay: string): YearDays => ({
  startDate: `${startYear}-08-${String(startDay).padStart(2, '0')}`,
  endDate: `${startYear + 1}-06-${endDay}`,
});
/** 2020 and 2026 both have 53 ISO weeks: the läsår that starts in either has a week 53 and a week 1 that are both odd. */
const YEARS: YearDays[] = [
  ...[15, 16, 17, 18, 19].map((startDay) => yearOf(2026, startDay, '11')),
  yearOf(2020, 15, '11'),
  yearOf(2020, 19, '11'),
  // A läsår that ends on a Monday, so that its last week has one school day.
  yearOf(2026, 15, '14'),
  yearOf(2026, 19, '14'),
];

const mondaysOf = (year: YearDays) => schoolWeeksOfYear(year);
interface SchoolDay {
  day: string;
  date: Date;
}

/** Every day of the läsår of one weekday (1 = Monday to 7 = Sunday): the days a lesson of that weekday is held on (a lesson has a weekday, and the other days are nobody's). */
function everyDay(year: YearDays, weekday: number): SchoolDay[] {
  const days: SchoolDay[] = [];
  for (let date = parseDay(year.startDate); dayOf(date) <= year.endDate; date = addDays(date, 1)) {
    if ((date.getUTCDay() || 7) === weekday) days.push({ day: dayOf(date), date });
  }
  return days;
}
/** Every school day of the läsår, Monday to Friday: the days the shared fixture lists a window's runs on (the web replays it; web/lib/placement-weeks.ts has no weekday of a lesson). */
function everySchoolDay(year: YearDays): SchoolDay[] {
  return [1, 2, 3, 4, 5].flatMap((weekday) => everyDay(year, weekday)).sort((a, b) => (a.day < b.day ? -1 : 1));
}
/** The lesson's weekday: all seven, so that a lesson on a Saturday or a Sunday is held to the same two properties as one on a Monday (E6-2: the weekday is obligatory). */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];
/** The days of `days` the window runs on, by the server's own `runsOn` (lesson-recurrence.ts), with the dates parsed once. */
function runDays(window: LessonWindow, days: readonly SchoolDay[]): string[] {
  const recurrence = {
    recurrence: window.recurrence,
    startDate: window.startDate === null ? null : parseDay(window.startDate),
    endDate: window.endDate === null ? null : parseDay(window.endDate),
  };
  return days.filter((day) => runsOn(recurrence, day.date)).map((day) => day.day);
}

/** The windows a lesson of a läsår can have: the three weeks, and a first and a last day before, in and after the cut. */
function windowsOf(year: YearDays): LessonWindow[] {
  const year1 = Number(year.startDate.slice(0, 4));
  const starts: Array<string | null> = [null, year.startDate, `${year1}-10-05`, `${year1 + 1}-01-13`];
  const ends: Array<string | null> = [null, `${year1}-12-18`, `${year1 + 1}-03-26`];
  return RECURRENCES.flatMap((recurrence) => starts.flatMap((startDate) => ends.map((endDate) => ({ recurrence, startDate, endDate }))));
}

describe('schoolWeeksOfYear', () => {
  it.each([
    ['a Saturday', '2026-08-15', '2026-08-17'],
    ['a Sunday', '2026-08-16', '2026-08-17'],
    ['a Monday', '2026-08-17', '2026-08-17'],
    ['a Tuesday', '2026-08-18', '2026-08-17'],
    ['a Wednesday', '2026-08-19', '2026-08-17'],
  ])('a läsår that starts on %s starts its first week on the Monday %s... which is %s', (_day, start, first) => {
    const weeks = schoolWeeksOfYear({ startDate: start, endDate: '2027-06-11' });
    expect(weeks[0]).toBe(first);
    expect(weeks[weeks.length - 1]).toBe('2027-06-07');
  });

  it('gives a week of its own to a läsår that starts on a Tuesday (it has school days), and none to the week that holds only a Saturday', () => {
    expect(schoolWeeksOfYear({ startDate: '2026-08-18', endDate: '2026-08-30' })).toEqual(['2026-08-17', '2026-08-24']);
    expect(schoolWeeksOfYear({ startDate: '2026-08-15', endDate: '2026-08-30' })).toEqual(['2026-08-17', '2026-08-24']);
  });

  it('counts a last week that ends on a Monday and not one that ends on a Sunday of a week that has no school day', () => {
    expect(schoolWeeksOfYear({ startDate: '2026-08-17', endDate: '2026-08-23' })).toEqual(['2026-08-17']);
    expect(schoolWeeksOfYear({ startDate: '2026-08-17', endDate: '2026-08-24' })).toEqual(['2026-08-17', '2026-08-24']);
  });
});

describe('splitWindow', () => {
  const year: YearDays = { startDate: '2026-08-15', endDate: '2027-06-11' };
  const whole: LessonWindow = { recurrence: 'ALL_WEEKS', startDate: null, endDate: null };

  it('cuts a lesson of the whole year at a Monday: the day before is the first half\'s last, the Monday the second half\'s first', () => {
    expect(splitWindow(whole, year, '2026-11-02')).toEqual({
      ok: true,
      before: { recurrence: 'ALL_WEEKS', startDate: null, endDate: '2026-11-01' },
      middle: { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: null },
      after: null,
    });
  });

  it('keeps the parity in both halves, so that odd weeks stay odd weeks', () => {
    const split = splitWindow({ recurrence: 'ODD_WEEKS', startDate: null, endDate: null }, year, '2026-11-02');
    expect(split.ok && [split.before!.recurrence, split.middle.recurrence]).toEqual(['ODD_WEEKS', 'ODD_WEEKS']);
  });

  it('cuts a period in three: before, in the period and after, and the period ends on its week\'s Sunday', () => {
    expect(splitWindow(whole, year, '2026-11-02', '2026-11-13')).toEqual({
      ok: true,
      before: { recurrence: 'ALL_WEEKS', startDate: null, endDate: '2026-11-01' },
      middle: { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: '2026-11-15' },
      after: { recurrence: 'ALL_WEEKS', startDate: '2026-11-16', endDate: null },
    });
  });

  it('has no first half for a lesson that starts at or after the cut, and leaves its own first day alone: the whole lesson is "from"', () => {
    expect(splitWindow({ recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: '2027-01-15' }, year, '2026-11-02')).toEqual({
      ok: true,
      before: null,
      middle: { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: '2027-01-15' },
      after: null,
    });
    expect(splitWindow({ recurrence: 'ALL_WEEKS', startDate: '2026-11-04', endDate: null }, year, '2026-11-02')).toMatchObject({
      before: null,
      middle: { startDate: '2026-11-04' },
    });
  });

  it('has no first half for a cut at the first Monday of the year: nothing ran before it', () => {
    expect(splitWindow(whole, year, '2026-08-17')).toEqual({ ok: true, before: null, middle: whole, after: null });
  });

  it('has no last half for a period that runs to the lesson\'s own end, and none for one that runs to the year\'s', () => {
    expect(splitWindow({ recurrence: 'ALL_WEEKS', startDate: null, endDate: '2026-12-18' }, year, '2026-11-02', '2026-12-20')).toMatchObject({ after: null });
    expect(splitWindow(whole, year, '2027-05-31', '2027-06-30')).toMatchObject({ after: null });
  });

  it('leaves out a half that would never be held: an odd-weeks lesson cut so that only an even week stays on one side', () => {
    const split = splitWindow({ recurrence: 'ODD_WEEKS', startDate: null, endDate: null }, year, '2026-11-02', '2026-11-08');
    // Week 45 is odd, so the lesson runs in it; the week after (46) is even.
    expect(split.ok && split.after).not.toBeNull();
    const evenOnly = splitWindow({ recurrence: 'ODD_WEEKS', startDate: null, endDate: null }, year, '2026-11-09', '2026-11-15');
    expect(evenOnly).toEqual({ ok: false, reason: 'NOTHING_IN_PERIOD' });
  });

  it.each([
    ['a day that is no Monday', { from: '2026-11-03' }, 'FROM_NOT_A_MONDAY'],
    ['a Monday before the first school week', { from: '2026-08-10' }, 'FROM_OUTSIDE_YEAR'],
    ['a Monday after the last school week', { from: '2027-06-14' }, 'FROM_OUTSIDE_YEAR'],
    ['a period that ends before it begins', { from: '2026-11-09', to: '2026-11-02' }, 'TO_BEFORE_FROM'],
  ])('refuses %s', (_name, input, reason) => {
    expect(splitWindow(whole, year, input.from, (input as { to?: string }).to)).toEqual({ ok: false, reason });
  });

  it('refuses a cut after the lesson\'s last day: nothing runs from it', () => {
    expect(splitWindow({ recurrence: 'ALL_WEEKS', startDate: null, endDate: '2026-10-30' }, year, '2026-11-02')).toEqual({ ok: false, reason: 'NOTHING_FROM' });
  });

  it('refuses a cut where only weeks of the other parity are left', () => {
    // An even-weeks lesson that ends in week 44 (the week of 2026-10-26, even): from the Monday after it runs on nothing.
    expect(splitWindow({ recurrence: 'EVEN_WEEKS', startDate: null, endDate: '2026-11-01' }, year, '2026-11-02')).toEqual({ ok: false, reason: 'NOTHING_FROM' });
  });
});

describe('mergeWindows', () => {
  const year: YearDays = { startDate: '2026-08-15', endDate: '2027-06-11' };

  it('puts two halves together that follow on each other, whichever order they are given in', () => {
    const first: LessonWindow = { recurrence: 'ALL_WEEKS', startDate: null, endDate: '2026-11-01' };
    const second: LessonWindow = { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: null };
    const merged = { ok: true, window: { recurrence: 'ALL_WEEKS', startDate: null, endDate: null } };
    expect(mergeWindows(first, second, year)).toEqual(merged);
    expect(mergeWindows(second, first, year)).toEqual(merged);
  });

  it('refuses halves of different parity: they are two lessons', () => {
    expect(
      mergeWindows({ recurrence: 'ODD_WEEKS', startDate: null, endDate: '2026-11-01' }, { recurrence: 'EVEN_WEEKS', startDate: '2026-11-02', endDate: null }, year),
    ).toEqual({ ok: false, reason: 'RECURRENCE' });
  });

  it('refuses halves that overlap: that is a lesson twice in the same week', () => {
    expect(
      mergeWindows({ recurrence: 'ALL_WEEKS', startDate: null, endDate: '2026-11-08' }, { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: null }, year),
    ).toEqual({ ok: false, reason: 'OVERLAP' });
    expect(
      mergeWindows({ recurrence: 'ALL_WEEKS', startDate: null, endDate: null }, { recurrence: 'ALL_WEEKS', startDate: '2026-11-02', endDate: null }, year),
    ).toEqual({ ok: false, reason: 'OVERLAP' });
  });

  it('refuses halves with a week between them that the lesson would have run in: a merge would add it', () => {
    expect(
      mergeWindows({ recurrence: 'ALL_WEEKS', startDate: null, endDate: '2026-11-01' }, { recurrence: 'ALL_WEEKS', startDate: '2026-11-09', endDate: null }, year),
    ).toEqual({ ok: false, reason: 'GAP' });
  });

  it('accepts halves with a week between them that the lesson would not have run in: an odd-weeks lesson with one even week between its halves', () => {
    // Week 45 (2026-11-02) is odd and week 46 (2026-11-09) even, week 47 odd: the gap is week 46.
    expect(
      mergeWindows({ recurrence: 'ODD_WEEKS', startDate: null, endDate: '2026-11-08' }, { recurrence: 'ODD_WEEKS', startDate: '2026-11-16', endDate: null }, year),
    ).toEqual({ ok: true, window: { recurrence: 'ODD_WEEKS', startDate: null, endDate: null } });
  });
});

describe('a lesson cut at a Monday and a period (Klart a)', () => {
  it('runs on exactly the days the lesson ran on: on each day exactly one half, and on no day a half when the lesson did not', () => {
    let cuts = 0;
    for (const weekday of WEEKDAYS) for (const year of YEARS) {
      const days = everyDay(year, weekday);
      const mondays = mondaysOf(year);
      for (const window of windowsOf(year)) {
        const ran = runDays(window, days);
        // Every fifth Monday, and the last: the cuts a school makes are anywhere, and the ends are where a week counts wrong.
        for (const [index, from] of mondays.entries()) {
          if (index % 5 !== 0 && index !== mondays.length - 1) continue;
          for (const to of [null, addWeeks(from, 2)]) {
            const split = weeks.splitWindow(window, year, from, to, weekday);
            if (!split.ok) {
              // A refusal is the answer when nothing runs from the cut or in the period: and then it is true.
              expect(['NOTHING_FROM', 'NOTHING_IN_PERIOD']).toContain(split.reason);
              const periodEnd = to ? dayOf(addDays(mondayOfDay(to), 6)) : year.endDate;
              expect(ran.filter((day) => day >= from && (split.reason === 'NOTHING_FROM' || day <= periodEnd))).toEqual([]);
              continue;
            }
            cuts += 1;
            const pieces = [split.before, split.middle, split.after].filter((piece): piece is LessonWindow => piece !== null);
            const held = new Map<string, number>();
            for (const piece of pieces) for (const day of runDays(piece, days)) held.set(day, (held.get(day) ?? 0) + 1);
            const ranSet = new Set(ran);
            const wrong = days.find(({ day }) => (held.get(day) ?? 0) !== (ranSet.has(day) ? 1 : 0));
            if (wrong) {
              throw new Error(`${year.startDate}: ${JSON.stringify(window)} cut at ${from}${to ? `..${to}` : ''}: ${wrong.day} ran ${ranSet.has(wrong.day)} and is held by ${held.get(wrong.day) ?? 0} of ${JSON.stringify(pieces)}`);
            }
            // The halves are where they should be: the first ends the day before the cut, and nothing of the others runs before it.
            if (split.before) expect(split.before.endDate).toBe(dayOf(addDays(parseDay(from), -1)));
            else expect(ran.every((day) => day >= from)).toBe(true);
            expect(runDays(split.middle, days).every((day) => day >= from)).toBe(true);
          }
        }
      }
    }
    expect(cuts).toBeGreaterThan(8000);
  });

  it('holds every half to a day the lesson is held on: a half that runs on no school day is left out, not made', () => {
    for (const weekday of WEEKDAYS) for (const year of YEARS.slice(0, 4)) {
      const days = everyDay(year, weekday);
      for (const window of windowsOf(year)) {
        for (const from of mondaysOf(year).filter((_, index) => index % 7 === 3)) {
          const split = weeks.splitWindow(window, year, from, addWeeks(from, 1), weekday);
          if (!split.ok) continue;
          for (const piece of [split.before, split.middle, split.after]) if (piece) expect(runDays(piece, days).length).toBeGreaterThan(0);
        }
      }
    }
  });
});

describe('cutting and putting together again (Klart b)', () => {
  it('gives back the lesson one began with: the same days, and the same window when no half was left out', () => {
    let merged = 0;
    for (const weekday of WEEKDAYS) for (const year of YEARS) {
      const days = everyDay(year, weekday);
      const mondays = mondaysOf(year);
      for (const window of windowsOf(year)) {
        for (const [index, from] of mondays.entries()) {
          if (index % 9 !== 1) continue;
          for (const to of [null, addWeeks(from, 3)]) {
            const split = weeks.splitWindow(window, year, from, to, weekday);
            if (!split.ok) continue;
            const pieces = [split.before, split.middle, split.after].filter((piece): piece is LessonWindow => piece !== null);
            // Put the halves together from the end, and in a shuffled order for the last two: the merge does not care which is given first.
            let together: LessonWindow = pieces[0]!;
            for (const next of pieces.slice(1)) {
              const result = weeks.mergeWindows(index % 2 === 0 ? together : next, index % 2 === 0 ? next : together, year, weekday);
              if (!result.ok) throw new Error(`${year.startDate}: ${JSON.stringify(window)} cut at ${from}${to ? `..${to}` : ''} did not merge: ${result.reason} ${JSON.stringify(pieces)}`);
              together = result.window;
            }
            expect(runDays(together, days)).toEqual(runDays(window, days));
            // The window is the one it was, whichever half was left out (g552 L-5): the first half left out leaves the second one with the lesson's own first day, and a last
            // half left out (a period to the end of the läsår, or to a week after which the lesson is never held) leaves the middle with the lesson's own end and not the
            // Sunday of the period.
            expect(together).toEqual(window);
            merged += 1;
          }
        }
      }
    }
    expect(merged).toBeGreaterThan(1400);
  });
});

function mondayOfDay(day: string): Date {
  const date = parseDay(day);
  return addDays(date, 1 - (date.getUTCDay() || 7));
}

function addWeeks(monday: string, weeks: number): string {
  return dayOf(addDays(parseDay(monday), weeks * 7 + 4));
}

/*
 * The weeks of a läsår and the days a lesson runs, implemented twice and checked against one list.
 *
 * The gateway reads them (lesson-weeks.ts, which is `runsOn` and the school weeks) for the cut and the merge, and the board reads them for the week
 * picker (web/lib/placement-weeks.ts: the packages share no build). If the two drift, the board offers a week the gateway does not cut at, or draws a lesson
 * in a week it does not run. Both suites replay src/calendar/__fixtures__/lesson-weeks-cases.json, which was GENERATED from this implementation: fix the code
 * and regenerate when a change is intended (WRITE_LESSON_WEEKS_FIXTURE=1 npx jest src/calendar/lesson-weeks.spec.ts), and never edit the JSON by hand,
 * because the web replays it.
 */
describe('the weeks agree with the shared fixture', () => {
  // The year's first and last day fall on every kind of weekday somewhere in the list, because the rule that decides which weeks a läsår has is at its edges: a
  // week counts when one of its five school days is in the year, so a year that starts on a Friday has its first week and one that ends on a Monday its last.
  const CASES: Array<{ name: string; year: YearDays; windows: LessonWindow[] }> = [
    ['a Saturday', 2026, 15],
    ['a Wednesday', 2026, 19],
    ['a Monday', 2026, 17],
    ['a Saturday of a year with 53 ISO weeks (two odd weeks in a row)', 2020, 15],
    ['a Friday and ends on a Monday', 2026, 21, '14'],
    ['a Sunday and ends on a Sunday', 2026, 16, '13'],
    ['a Tuesday and ends on a Saturday', 2026, 18, '12'],
  ].map(([name, startYear, startDay, endDay]) => {
    const year = yearOf(startYear as number, startDay as number, (endDay as string | undefined) ?? '11');
    const first = Number(year.startDate.slice(0, 4));
    return {
      name: `a läsår that starts on ${name as string}`,
      year,
      windows: [
        { recurrence: 'ODD_WEEKS' as const, startDate: null, endDate: null },
        { recurrence: 'EVEN_WEEKS' as const, startDate: `${first}-10-05`, endDate: `${first + 1}-03-26` },
        { recurrence: 'ALL_WEEKS' as const, startDate: `${first}-10-14`, endDate: `${first + 1}-01-15` },
      ],
    };
  });

  const generated = CASES.map(({ name, year, windows }) => ({
    name,
    year,
    mondays: schoolWeeksOfYear(year),
    windows: windows.map((window) => ({ ...window, runs: runDays(window, everySchoolDay(year)) })),
  }));
  const FILE = `${__dirname}/__fixtures__/lesson-weeks-cases.json`;

  it('is the fixture the web replays', () => {
    if (process.env['WRITE_LESSON_WEEKS_FIXTURE'] === '1') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('node:fs').writeFileSync(FILE, `${JSON.stringify({ cases: generated }, null, 1)}\n`);
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const stored = JSON.parse(require('node:fs').readFileSync(FILE, 'utf8')) as { cases: unknown };
    expect(stored.cases).toEqual(generated);
  });

  it('has a week 53 and a week 1 that are both odd in one of its läsår, and a läsår whose first week is partial', () => {
    const twenty = generated[3]!;
    expect(twenty.mondays).toContain('2020-12-28');
    expect(twenty.mondays).toContain('2021-01-04');
    expect(generated[0]!.mondays[0]).toBe('2026-08-17');
  });
});
