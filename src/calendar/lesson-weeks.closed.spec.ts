import * as weeks from './lesson-weeks';
import type { LessonWindow, YearDays } from './lesson-weeks';

/*
 * E6-2: what the module has been given by the first caller. A lesson's class has its days off (the school's lov, `year.closed`), and a period that reaches the lesson's own end
 * leaves the middle with that end, so that cutting and putting together gives back the same window.
 */

const WINDOW = (recurrence: LessonWindow['recurrence'], startDate: string | null, endDate: string | null): LessonWindow => ({ recurrence, startDate, endDate });
const base: YearDays = { startDate: '2026-08-17', endDate: '2027-06-11' };
const days = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let day = new Date(`${from}T00:00:00Z`); day <= new Date(`${to}T00:00:00Z`); day.setUTCDate(day.getUTCDate() + 1)) out.push(day.toISOString().slice(0, 10));
  return out;
};
/** A year whose class is off from the 2nd to the 13th of November (a lov of two weeks). */
const withLov = (closed: string[]): YearDays => ({ ...base, closed: new Set(closed) });
const lov = days('2026-11-02', '2026-11-13');

describe('a lov is no day the lesson can be held on', () => {
  it('leaves out a half that has only lov in it: a Monday lesson of the two weeks of the lov has no half in the period', () => {
    const lesson = WINDOW('ALL_WEEKS', '2026-11-02', '2026-11-13');
    // without the lov the period is the lesson's two Mondays; with it nothing of the lesson is held at all
    expect(weeks.splitWindow(lesson, base, '2026-11-02', null, 1)).toMatchObject({ ok: true });
    expect(weeks.splitWindow(lesson, withLov(lov), '2026-11-02', null, 1)).toEqual({ ok: false, reason: 'NOTHING_FROM' });
  });

  it('does not keep a last half that is only lov, and gives the middle the lesson\'s own end', () => {
    const lesson = WINDOW('ALL_WEEKS', null, '2026-11-13');
    // a cut at the 26th of October with a period to the 1st: what is left, the 2nd to the 13th of November, is lov
    const split = weeks.splitWindow(lesson, withLov(lov), '2026-10-26', '2026-11-01', 1);
    expect(split).toMatchObject({ ok: true, middle: { startDate: '2026-10-26', endDate: '2026-11-13' }, after: null });
    // without the lov it is a half
    expect(weeks.splitWindow(lesson, base, '2026-10-26', '2026-11-01', 1)).toMatchObject({ ok: true, middle: { endDate: '2026-11-01' }, after: { startDate: '2026-11-02', endDate: '2026-11-13' } });
  });

  it('puts together halves with only lov between them: the gap is no gap', () => {
    const first = WINDOW('ALL_WEEKS', null, '2026-10-30');
    const second = WINDOW('ALL_WEEKS', '2026-11-16', null);
    expect(weeks.mergeWindows(first, second, base, 1)).toEqual({ ok: false, reason: 'GAP' });
    expect(weeks.mergeWindows(first, second, withLov(lov), 1)).toEqual({ ok: true, window: WINDOW('ALL_WEEKS', null, null) });
  });

  it('still counts a day that is not in the lov: one Monday between the halves outside it is a gap', () => {
    const first = WINDOW('ALL_WEEKS', null, '2026-10-30');
    const second = WINDOW('ALL_WEEKS', '2026-11-16', null);
    expect(weeks.mergeWindows(first, second, withLov(days('2026-11-02', '2026-11-06')), 1)).toEqual({ ok: false, reason: 'GAP' });
  });

  it('does not move the weeks of the läsår: a lov is still weeks of it, and a cut in the lov is a cut', () => {
    expect(weeks.schoolWeeksOfYear(withLov(lov))).toEqual(weeks.schoolWeeksOfYear(base));
    expect(weeks.splitWindow(WINDOW('ALL_WEEKS', null, null), withLov(lov), '2026-11-09', null, 1)).toMatchObject({ ok: true, before: { endDate: '2026-11-08' } });
  });
});

describe('a period that reaches the lesson\'s own end (g552 L-5)', () => {
  it('leaves the middle with the lesson\'s end: null stays null and a date stays the date, not the Sunday of the period', () => {
    const open = weeks.splitWindow(WINDOW('ALL_WEEKS', null, null), base, '2027-05-31', '2027-06-30', 1);
    expect(open).toMatchObject({ ok: true, middle: { startDate: '2027-05-31', endDate: null }, after: null });
    const dated = weeks.splitWindow(WINDOW('ALL_WEEKS', null, '2027-03-26'), base, '2027-03-15', '2027-04-30', 1);
    expect(dated).toMatchObject({ ok: true, middle: { startDate: '2027-03-15', endDate: '2027-03-26' }, after: null });
  });

  it('gives back the same window when the halves are put together', () => {
    const lesson = WINDOW('ALL_WEEKS', null, null);
    const split = weeks.splitWindow(lesson, base, '2027-05-31', '2027-06-13', 1); // the last two weeks of the läsår
    if (!split.ok) throw new Error('no split');
    expect(split.after).toBeNull();
    expect(weeks.mergeWindows(split.before!, split.middle, base, 1)).toEqual({ ok: true, window: lesson });
  });

  it('holds a period that ends before the lesson does: the lesson\'s last half is still there, and the middle ends on the Sunday of the period', () => {
    const split = weeks.splitWindow(WINDOW('ALL_WEEKS', null, null), base, '2026-11-02', '2026-11-13', 1);
    expect(split).toMatchObject({ ok: true, middle: { endDate: '2026-11-15' }, after: { startDate: '2026-11-16', endDate: null } });
  });
});
