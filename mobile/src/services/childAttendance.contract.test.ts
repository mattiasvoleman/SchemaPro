import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { en } from '../i18n/en';
import { sv } from '../i18n/sv';

/*
 * The child's attendance: the app's hand-written copy of the gateway's answer, and its words beside the web's.
 * A mark the gateway adds would otherwise be drawn as its message key, in an app that is already installed.
 */

const ROOT = join(__dirname, '..', '..', '..');
const read = (...path: string[]): string => readFileSync(join(ROOT, ...path), 'utf8');
const VIEW = read('src', 'guardian-attendance', 'attendance-view.ts');
const APP = read('mobile', 'src', 'services', 'childAttendance.ts');

const union = (source: string, start: RegExp): string[] => {
  const found = start.exec(source);
  if (!found) return [];
  const body = source.slice(found.index + found[0].length);
  return [...body.slice(0, body.indexOf(';')).matchAll(/["']([A-Z_]+)["']/g)].map((one) => one[1]!);
};

const fields = (source: string, name: string): string[] => {
  const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? '';
  return [...body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/^ {2}(?:readonly )?(\w+)\??:/gm)].map((one) => one[1]!);
};

it('has the gateway’s marks, covers and fields', () => {
  const marks = union(VIEW, /export type AttendanceMark = /);
  expect(marks.length).toBeGreaterThan(3);
  expect(union(APP, /export type AttendanceMark = /)).toEqual(marks);
  for (const messages of [sv, en]) expect(Object.keys(messages.childAttendance.mark).sort()).toEqual([...marks].sort());
  for (const messages of [sv, en]) expect(Object.keys(messages.childAttendance.cover)).toEqual(union(VIEW, /\n {2}cover: /));
  for (const [mine, theirs] of [
    ['AttendanceLesson', 'AttendanceLessonView'],
    ['AttendanceSums', 'AttendanceSums'],
    ['AttendanceDay', 'AttendanceDayView'],
    ['AttendanceMonth', 'AttendanceMonthView'],
  ] as const) {
    expect(fields(APP, mine).length).toBeGreaterThan(2);
    expect([mine, fields(APP, mine)]).toEqual([mine, fields(VIEW, theirs)]);
  }
});

it.each([['sv', sv], ['en', en]] as const)('says in %s what the web says', (locale, app) => {
  const web = JSON.parse(read('web', 'messages', `${locale}.json`)).childAttendance as Record<string, unknown>;
  const mine = app.childAttendance as unknown as Record<string, unknown>;
  // The plurals are written differently in the two catalogues, and the app's button says show or hide.
  const same = Object.keys(mine).filter((key) => web[key] !== undefined && key !== 'basis');
  expect(same.length).toBeGreaterThan(15);
  for (const key of same) expect([key, mine[key]]).toEqual([key, web[key]]);
  expect(app.childAttendance.showLessons).toBe(web['lessons']);
});
