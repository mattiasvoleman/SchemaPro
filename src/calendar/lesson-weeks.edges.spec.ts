import type { LessonRecurrence } from '@prisma/client';
import * as weeks from './lesson-weeks';
import { schoolWeeksOfYear, type LessonWindow, type YearDays } from './lesson-weeks';
import { weeksOfYear } from './school-weeks';

/*
 * E6, Veckor på brädet: the edges of the weeks of a läsår and of the windows, each held by a case of its own.
 *
 * lesson-weeks.spec.ts holds the two properties over a spread of läsår and windows. What a spread of cases does not say is where the lines are drawn: a läsår
 * that starts on a Friday, a window that ends the day the next begins, a half that ends in the middle of a week, a date the database hands back as a timestamp.
 * Each case here was a change to the module that the property cases let through (found by changing it and running them).
 */

/** The lesson's weekday for the cases below that do not say one: a Monday lesson (E6-2: the weekday is obligatory, so a case that is about the weeks and not the day names none). */
const MONDAY = 1;
const splitWindow = (window: LessonWindow, year: YearDays, from: string, to?: string | null) => weeks.splitWindow(window, year, from, to ?? null, MONDAY);
const mergeWindows = (a: LessonWindow, b: LessonWindow, year: YearDays) => weeks.mergeWindows(a, b, year, MONDAY);
const runsInYear = (window: LessonWindow, year: YearDays, within?: { from: string; to: string }) => weeks.runsInYear(window, year, within, MONDAY);

const WINDOW = (recurrence: LessonRecurrence, startDate: string | null, endDate: string | null): LessonWindow => ({ recurrence, startDate, endDate });
const year: YearDays = { startDate: '2026-08-17', endDate: '2027-06-11' };

describe('the weeks of a läsår', () => {
  it('gives a läsår that starts on a Friday its first week: one school day in it is enough', () => {
    expect(schoolWeeksOfYear({ startDate: '2026-08-21', endDate: '2026-09-06' })).toEqual(['2026-08-17', '2026-08-24', '2026-08-31']);
  });

  it('gives a läsår that lies in a week-end no week, and refuses every cut in it', () => {
    const weekend: YearDays = { startDate: '2026-08-15', endDate: '2026-08-16' };
    expect(schoolWeeksOfYear(weekend)).toEqual([]);
    expect(splitWindow(WINDOW('ALL_WEEKS', null, null), weekend, '2026-08-17')).toEqual({ ok: false, reason: 'FROM_OUTSIDE_YEAR' });
  });

  it('stops at 120 weeks for a span that is no läsår, so that a wrong date cannot make a long list', () => {
    expect(schoolWeeksOfYear({ startDate: '2026-01-05', endDate: '2030-01-05' })).toHaveLength(120);
  });

  it('differs from the weeks school-weeks.ts reads in one week only: the Monday before a läsår that starts on a Saturday or a Sunday', () => {
    // weeksOfYear (the generator's and the closed weeks') starts at the Monday of the week that holds the first day; this one at the first week with a school day.
    const saturday: YearDays = { startDate: '2026-08-15', endDate: '2027-06-11' };
    const all = weeksOfYear(saturday).map((week) => week.monday);
    const school = schoolWeeksOfYear(saturday);
    expect(all.filter((monday) => !school.includes(monday))).toEqual(['2026-08-10']);
    expect(school.filter((monday) => !all.includes(monday))).toEqual([]);
    const wednesday: YearDays = { startDate: '2026-08-19', endDate: '2027-06-11' };
    expect(weeksOfYear(wednesday).map((week) => week.monday)).toEqual(schoolWeeksOfYear(wednesday));
  });
});

describe('runsInYear', () => {
  it('counts the läsår\'s first and last day as days of it', () => {
    expect(runsInYear(WINDOW('ALL_WEEKS', '2026-08-17', '2026-08-17'), year)).toBe(true);
    expect(weeks.runsInYear(WINDOW('ALL_WEEKS', '2027-06-11', '2027-06-11'), year, undefined, 5)).toBe(true); // the last day is a Friday
  });

  it('looks only in the span it is given: a window that runs after it does not run in it', () => {
    const window = WINDOW('ALL_WEEKS', '2026-11-02', null);
    expect(runsInYear(window, year, { from: '2026-08-17', to: '2026-08-31' })).toBe(false);
    expect(runsInYear(window, year, { from: '2026-10-26', to: '2026-11-02' })).toBe(true);
    // and a window that ran before it
    expect(runsInYear(WINDOW('ALL_WEEKS', null, '2026-08-31'), year, { from: '2026-11-02', to: '2026-11-30' })).toBe(false);
  });
});

describe('mergeWindows: where one ends and the other begins', () => {
  const merged = (startDate: string | null, endDate: string | null) => ({ ok: true, window: { recurrence: 'ALL_WEEKS', startDate, endDate } });

  it('puts together halves that follow on each other in the middle of a week: one ends on the Wednesday, the other begins on the Thursday', () => {
    expect(mergeWindows(WINDOW('ALL_WEEKS', null, '2026-11-04'), WINDOW('ALL_WEEKS', '2026-11-05', null), year)).toEqual(merged(null, null));
    expect(mergeWindows(WINDOW('ALL_WEEKS', '2026-10-01', '2026-11-04'), WINDOW('ALL_WEEKS', '2026-11-05', '2026-12-18'), year)).toEqual(merged('2026-10-01', '2026-12-18'));
  });

  it('refuses halves that share one day: the lesson would be held twice on it', () => {
    expect(mergeWindows(WINDOW('ALL_WEEKS', null, '2026-11-05'), WINDOW('ALL_WEEKS', '2026-11-05', null), year)).toEqual({ ok: false, reason: 'OVERLAP' });
  });

  it('refuses halves with the Thursday and the Friday between them, and not halves with only the week-end between them', () => {
    // a Thursday lesson: the Thursday between them is a day it would have been held
    expect(weeks.mergeWindows(WINDOW('ALL_WEEKS', null, '2026-11-04'), WINDOW('ALL_WEEKS', '2026-11-09', null), year, 4)).toEqual({ ok: false, reason: 'GAP' });
    expect(weeks.mergeWindows(WINDOW('ALL_WEEKS', null, '2026-11-06'), WINDOW('ALL_WEEKS', '2026-11-09', null), year, 4)).toEqual(merged(null, null));
  });

  it('reads dates the database hands back as timestamps, in a window to cut and in two to put together', () => {
    const stamped = WINDOW('ALL_WEEKS', '2026-11-04T00:00:00.000Z', '2027-01-15T00:00:00.000Z');
    expect(splitWindow(stamped, year, '2026-11-02')).toMatchObject({ ok: true, before: null, middle: { startDate: '2026-11-04', endDate: '2027-01-15' } });
    expect(weeks.splitWindow(stamped, year, '2026-11-09', null, 3)).toMatchObject({ ok: true, before: { startDate: '2026-11-04', endDate: '2026-11-08' }, middle: { endDate: '2027-01-15' } }); // a Wednesday lesson
    // a bound that cannot be read is no bound (runsOn): the cut after the window's last day has to be refused all the same
    expect(splitWindow(stamped, year, '2027-01-18')).toEqual({ ok: false, reason: 'NOTHING_FROM' });
    expect(mergeWindows(WINDOW('ALL_WEEKS', null, '2026-11-01T00:00:00.000Z'), WINDOW('ALL_WEEKS', '2026-11-02T00:00:00.000Z', null), year)).toMatchObject({ ok: true });
  });
});
