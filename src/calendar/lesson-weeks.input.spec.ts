import * as weeks from './lesson-weeks';
import type { LessonWindow, YearDays } from './lesson-weeks';

/*
 * E6, Veckor på brädet: `from` and `to` come out of a request, and are dates or are refused.
 *
 * splitWindow reads its dates through the Date of the platform, which makes a date that does not exist into another (2027-02-29 is the Monday 2027-03-01, and
 * 2026-11-31 is the 1st of December), and throws a RangeError for a text that is no date at all. A cut at "2027-02-29" was a cut at the 1st of March whose second
 * half began on a day that does not exist, and a period that ended "2026-11-31" was one to the 6th of December.
 */

/** The lesson's weekday for the cases below that do not say one: a Monday lesson (E6-2: the weekday is obligatory, so a case that is about the weeks and not the day names none). */
const MONDAY = 1;
const splitWindow = (window: LessonWindow, year: YearDays, from: string, to?: string | null) => weeks.splitWindow(window, year, from, to ?? null, MONDAY);

const year: YearDays = { startDate: '2026-08-17', endDate: '2027-06-11' };
const whole: LessonWindow = { recurrence: 'ALL_WEEKS', startDate: null, endDate: null };
const invalid = { ok: false, reason: 'INVALID_DATE' };

describe('splitWindow refuses a day that does not exist', () => {
  it('refuses a cut at a day that the platform would read as a Monday of the next month', () => {
    expect(splitWindow(whole, year, '2027-02-29')).toEqual(invalid); // read as Monday the 1st of March
    expect(splitWindow(whole, year, '2026-02-30')).toEqual(invalid); // read as Monday the 2nd of March, before the läsår: not "outside" it, no day
    expect(splitWindow(whole, year, '2027-02-30')).toEqual({ ok: false, reason: 'FROM_NOT_A_MONDAY' }); // read as a Tuesday
  });

  it('refuses a period that ends on a day that does not exist, or in something that is no date, instead of cutting it to another day or throwing', () => {
    expect(splitWindow(whole, year, '2026-11-02', '2026-11-31')).toEqual(invalid);
    expect(splitWindow(whole, year, '2026-11-02', '2026-13-01')).toEqual(invalid);
    expect(splitWindow(whole, year, '2026-11-02', 'garbage')).toEqual(invalid);
    expect(splitWindow(whole, year, '2026-11-02', '2026-11-13T00:00:00.000Z')).toEqual(invalid);
  });

  it('still reads a text that is no date as no Monday, and leaves the period out when there is none', () => {
    expect(splitWindow(whole, year, 'garbage')).toEqual({ ok: false, reason: 'FROM_NOT_A_MONDAY' });
    for (const none of [null, undefined, '']) expect(splitWindow(whole, year, '2026-11-02', none)).toMatchObject({ ok: true, middle: { startDate: '2026-11-02', endDate: null } });
  });

  it('is unchanged for the days that exist, the leap day among them', () => {
    const leap: YearDays = { startDate: '2027-08-16', endDate: '2028-06-09' };
    expect(splitWindow(whole, leap, '2028-02-28', '2028-02-29')).toMatchObject({ ok: true, before: { endDate: '2028-02-27' }, middle: { startDate: '2028-02-28', endDate: '2028-03-05' } });
    expect(splitWindow(whole, year, '2027-03-01')).toMatchObject({ ok: true, middle: { startDate: '2027-03-01' } });
  });
});
