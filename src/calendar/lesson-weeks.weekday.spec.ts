import type { LessonRecurrence } from '@prisma/client';
import { mergeWindows, runsInYear, schoolWeeksOfYear, splitWindow, type LessonWindow, type YearDays } from './lesson-weeks';
import { runsOn } from './lesson-recurrence';
import { addDays, dayOf, parseDay } from './school-weeks';

/*
 * E6, Veckor på brädet: a lesson is held on ONE weekday of its weeks, and the cut has to know which.
 *
 * lesson-weeks.ts decides "this half runs" and "there is a week between the halves the lesson would have run in" from the days Monday to Friday together. A lesson
 * of a Friday whose window ends on a Tuesday is held no day from the cut at all, and a half of a Monday lesson that starts on a Wednesday is never held; neither
 * is a half to keep. The weekday is the last argument (as meetOnlyInClosedWeeks takes it), and without it the answer is the one it was.
 */

const year: YearDays = { startDate: '2026-08-15', endDate: '2027-06-11' };
const WINDOW = (recurrence: LessonRecurrence, startDate: string | null, endDate: string | null): LessonWindow => ({ recurrence, startDate, endDate });
const whole = WINDOW('ALL_WEEKS', null, null);

describe('splitWindow knows the lesson\'s weekday', () => {
  it('refuses a cut from which a Friday lesson is not held at all, though its window still has the Monday and the Tuesday of the cut week', () => {
    const window = WINDOW('ALL_WEEKS', null, '2026-11-03'); // ends on the Tuesday after the cut
    expect(splitWindow(window, year, '2026-11-02', null, 5)).toEqual({ ok: false, reason: 'NOTHING_FROM' });
    // A Tuesday lesson is held on the 3rd, and the cut is a cut.
    expect(splitWindow(window, year, '2026-11-02', null, 2)).toMatchObject({ ok: true, middle: { startDate: '2026-11-02', endDate: '2026-11-03' } });
  });

  it('refuses a period in which the lesson\'s own day is not held, though another weekday of the period is', () => {
    // The lesson starts on the Thursday of the period week (the 5th): a Monday lesson is first held on the 9th, after the period.
    const window = WINDOW('ALL_WEEKS', '2026-11-05', null);
    expect(splitWindow(window, year, '2026-11-02', '2026-11-08', 1)).toEqual({ ok: false, reason: 'NOTHING_IN_PERIOD' });
    expect(splitWindow(window, year, '2026-11-02', '2026-11-08', 5)).toMatchObject({ ok: true });
  });

  it('leaves out a first half in which the lesson is never held: a Monday lesson that starts on the Wednesday before the cut', () => {
    const window = WINDOW('ALL_WEEKS', '2026-10-28', null); // a Wednesday; the cut is the Monday after
    expect(splitWindow(window, year, '2026-11-02', null, 1)).toEqual({ ok: true, before: null, middle: window, after: null });
    // A Thursday lesson is held on the 29th, so it has a first half.
    expect(splitWindow(window, year, '2026-11-02', null, 4)).toMatchObject({ ok: true, before: { startDate: '2026-10-28', endDate: '2026-11-01' } });
  });

  it('leaves out a last half in which the lesson is never held: a Friday lesson whose window ends on the Tuesday after the period', () => {
    const window = WINDOW('ALL_WEEKS', null, '2026-11-17');
    const split = splitWindow(window, year, '2026-11-02', '2026-11-08', 5);
    expect(split).toMatchObject({ ok: true, after: { startDate: '2026-11-09', endDate: '2026-11-17' } });
    // the Friday of the 13th is in the last half; a window that ends on the Thursday before it has no last half for a Friday lesson
    const short = WINDOW('ALL_WEEKS', null, '2026-11-12');
    expect(splitWindow(short, year, '2026-11-02', '2026-11-08', 5)).toMatchObject({ ok: true, after: null });
    // the same window for a lesson on the Tuesday still has its last half (its Tuesday, the 10th, is in it)
    expect(splitWindow(short, year, '2026-11-02', '2026-11-08', 2)).toMatchObject({ ok: true, after: { startDate: '2026-11-09' } });
  });

  it('holds a lesson on a Saturday to its own day: a half that has only the week-end in it is a half, and the lesson is held in the week-end of the cut', () => {
    const window = WINDOW('ALL_WEEKS', '2026-10-31', null); // a Saturday
    expect(splitWindow(window, year, '2026-11-02', null, 6)).toMatchObject({ ok: true, before: { startDate: '2026-10-31', endDate: '2026-11-01' } });
    // a Monday lesson has nothing in that half
    expect(splitWindow(window, year, '2026-11-02', null, 1)).toMatchObject({ ok: true, before: null });
    // and a window that ends on the Saturday of the last week still has its Saturday from the last Monday
    expect(splitWindow(WINDOW('ALL_WEEKS', null, '2027-06-05'), year, '2027-05-31', null, 6)).toMatchObject({ ok: true });
  });

  it('needs the weekday: a lesson is held one day in the week, and without it a half could be kept that is never held', () => {
    expect(() => (splitWindow as unknown as (...args: unknown[]) => unknown)(whole, year, '2026-11-02', null)).toThrow(RangeError);
    const first = WINDOW('ALL_WEEKS', null, '2026-10-28');
    const second = WINDOW('ALL_WEEKS', '2026-11-02', null);
    expect(() => (mergeWindows as unknown as (...args: unknown[]) => unknown)(first, second, year)).toThrow(RangeError);
    expect(() => (runsInYear as unknown as (...args: unknown[]) => unknown)(whole, year)).toThrow(RangeError);
  });

  it('refuses a weekday that is no weekday', () => {
    for (const bad of [0, 8, 1.5, Number.NaN]) expect(() => splitWindow(whole, year, '2026-11-02', null, bad)).toThrow(RangeError);
  });
});

describe('mergeWindows knows the lesson\'s weekday', () => {
  it('puts together halves with only days between them that the lesson is not held on: a Monday lesson, a window that ends on the Wednesday', () => {
    const first = WINDOW('ALL_WEEKS', null, '2026-10-28');
    const second = WINDOW('ALL_WEEKS', '2026-11-02', null);
    // the Thursday and the Friday between them are not Mondays
    expect(mergeWindows(first, second, year, 1)).toEqual({ ok: true, window: whole });
    expect(mergeWindows(first, second, year, 4)).toEqual({ ok: false, reason: 'GAP' });
  });

  it('refuses halves with a Saturday between them that a Saturday lesson would have been held on: a merge would add it', () => {
    const first = WINDOW('ALL_WEEKS', null, '2026-10-30'); // a Friday
    const second = WINDOW('ALL_WEEKS', '2026-11-02', null);
    expect(mergeWindows(first, second, year, 6)).toEqual({ ok: false, reason: 'GAP' });
    expect(mergeWindows(first, second, year, 5)).toEqual({ ok: true, window: whole });
  });
});

describe('a lesson cut and put together again, whatever its weekday', () => {
  /** The days of the läsår that fall on a weekday, with their dates parsed once. */
  const lessonDays = new Map<string, Array<{ day: string; date: Date }>>();
  const daysOn = (of: YearDays, dayOfWeek: number): Array<{ day: string; date: Date }> => {
    const key = `${of.startDate}|${of.endDate}|${dayOfWeek}`;
    let list = lessonDays.get(key);
    if (!list) {
      list = [];
      for (let date = parseDay(of.startDate); dayOf(date) <= of.endDate; date = addDays(date, 1)) if ((date.getUTCDay() || 7) === dayOfWeek) list.push({ day: dayOf(date), date });
      lessonDays.set(key, list);
    }
    return list;
  };
  /** The days of the weekday the window runs on, by the server's own runsOn (lesson-recurrence.ts). */
  const heldDays = (window: LessonWindow, of: YearDays, dayOfWeek: number): string[] => {
    const recurrence = {
      recurrence: window.recurrence,
      startDate: window.startDate === null ? null : parseDay(window.startDate),
      endDate: window.endDate === null ? null : parseDay(window.endDate),
    };
    return daysOn(of, dayOfWeek)
      .filter(({ date }) => runsOn(recurrence, date))
      .map(({ day }) => day);
  };

  it('holds exactly one half on each day it was held, no half on another, and no half that is never held; a refusal is where nothing is held', () => {
    const years: YearDays[] = [
      { startDate: '2026-08-15', endDate: '2027-06-11' },
      { startDate: '2026-08-19', endDate: '2027-06-14' },
      { startDate: '2020-08-15', endDate: '2021-06-11' },
    ];
    const failures: string[] = [];
    let checked = 0;
    const week = (monday: string, offset: number): string => dayOf(addDays(parseDay(monday), offset));
    for (const of of years) {
      // The cuts: a Monday in the autumn, two across the new year (week 53 and week 1 are both odd in these years) and one in the spring.
      const first = Number(of.startDate.slice(0, 4));
      const cuts = schoolWeeksOfYear(of).filter((monday) => [`${first}-10-05`, `${first}-12-21`, `${first}-12-28`, `${first + 1}-01-04`, `${first + 1}-04-12`].includes(monday));
      for (const dayOfWeek of [1, 2, 3, 4, 5, 6, 7]) {
        for (const recurrence of ['ALL_WEEKS', 'ODD_WEEKS', 'EVEN_WEEKS'] as const) {
          for (const from of cuts) {
            // Windows with their first and last day before, in and after the cut week, on every kind of day.
            const starts = [null, week(from, -17), week(from, -4), week(from, -1), week(from, 3), week(from, 10)];
            const ends = [null, week(from, 1), week(from, 4), week(from, 6), week(from, 11), week(from, 30)];
            for (const startDate of starts) {
              for (const endDate of ends) {
                if (startDate !== null && endDate !== null && startDate > endDate) continue;
                const window = WINDOW(recurrence, startDate, endDate);
                const held = heldDays(window, of, dayOfWeek);
                for (const to of [null, week(from, 9)]) {
                  const periodEnd = to === null ? of.endDate : week(from, 13);
                  const split = splitWindow(window, of, from, to, dayOfWeek);
                  const label = `${of.startDate} weekday ${dayOfWeek} ${JSON.stringify(window)} from ${from} to ${to}`;
                  if (!split.ok) {
                    const nothing = held.filter((day) => day >= from && (split.reason === 'NOTHING_FROM' || day <= periodEnd));
                    if (nothing.length > 0) failures.push(`${label}: refused ${split.reason} but the lesson is held ${nothing[0]}`);
                    continue;
                  }
                  checked += 1;
                  const pieces = [split.before, split.middle, split.after].filter((piece): piece is LessonWindow => piece !== null);
                  const each = pieces.map((piece) => heldDays(piece, of, dayOfWeek));
                  if (JSON.stringify(each.flat().sort()) !== JSON.stringify(held)) failures.push(`${label}: the halves hold ${JSON.stringify(each)}, the lesson ${JSON.stringify(held)}`);
                  each.forEach((list, index) => list.length === 0 && failures.push(`${label}: half ${index} is never held: ${JSON.stringify(pieces)}`));
                  let together = pieces[0]!;
                  for (const next of pieces.slice(1)) {
                    const merged = mergeWindows(together, next, of, dayOfWeek);
                    if (!merged.ok) failures.push(`${label}: the halves do not go together again (${merged.reason}): ${JSON.stringify(pieces)}`);
                    else together = merged.window;
                  }
                  if (JSON.stringify(heldDays(together, of, dayOfWeek)) !== JSON.stringify(held)) failures.push(`${label}: put together again it is held ${JSON.stringify(heldDays(together, of, dayOfWeek))}`);
                }
              }
            }
          }
        }
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect(checked).toBeGreaterThan(4000);
  });

  it('answers runsInYear for the lesson\'s own day', () => {
    const window = WINDOW('ALL_WEEKS', '2026-11-02', '2026-11-04'); // Monday to Wednesday
    expect(runsInYear(window, year, undefined, 1)).toBe(true);
    expect(runsInYear(window, year, undefined, 3)).toBe(true);
    expect(runsInYear(window, year, undefined, 5)).toBe(false);
    expect(runsInYear(window, year, { from: '2026-11-03', to: '2026-11-30' }, 1)).toBe(false);
  });
});
