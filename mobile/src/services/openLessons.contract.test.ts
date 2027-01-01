import * as fs from 'fs';
import * as path from 'path';
import { en } from '../i18n/en';
import { sv } from '../i18n/sv';

/*
 * Öppna lektioner: the app's hand-written copy of the gateway's answers, and its words beside the web's.
 */

const ROOT = path.join(__dirname, '..', '..', '..');
const read = (...parts: string[]): string => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

const fields = (source: string, name: string): string[] => {
  const body = new RegExp(`export interface ${name} \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? '';
  return [...body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/^ {2}(?:readonly )?(\w+)\??:/gm)].map((one) => one[1]!);
};

it('has the gateway’s fields of an open lesson', () => {
  const gateway = read('src', 'reporting-rate', 'reporting-rate.service.ts');
  const app = read('mobile', 'src', 'services', 'openLessons.ts');
  expect(fields(app, 'OpenLesson').length).toBeGreaterThan(5);
  expect(fields(app, 'OpenLesson')).toEqual(fields(gateway, 'OpenLessonView'));
  for (const name of ['openAfterDays', 'open']) expect(fields(gateway, 'MyReportingView')).toContain(name);
});

it('asks routes the gateway has, and reads the names they answer with', () => {
  const controller = read('src', 'attendance', 'attendance.controller.ts');
  for (const route of ["@Get('lessons/:lessonId/reported-absences')", "@Get('lessons/:lessonId/records')"]) expect(controller).toContain(route);
  const service = read('src', 'attendance', 'attendance.service.ts');
  expect(fields(service, 'ReportedAbsencesResult')).toEqual(['studentIds']);
  expect(fields(service, 'LessonAttendanceResult')).toEqual(['records']);
});

it.each([['sv', sv], ['en', en]] as const)('says in %s what the web says', (locale, app) => {
  const web = JSON.parse(read('web', 'messages', `${locale}.json`)) as {
    reportingRate: { teacher: { open: Record<string, string> } };
    teacherAttendance: Record<string, string>;
  };
  const open = web.reportingRate.teacher.open;
  expect([app.openLessons.title, app.openLessons.overdue, app.openLessons.emptyTitle, app.openLessons.emptyBody]).toEqual([
    open['title'],
    open['overdue'],
    open['emptyTitle'],
    open['emptyBody'],
  ]);
  expect(app.attendance.reportedAbsent).toBe(web.teacherAttendance['reportedAbsent']);
});
