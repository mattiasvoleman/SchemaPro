import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { en } from '../i18n/en';
import { sv } from '../i18n/sv';

/*
 * The family's week: the gateway's lesson, and the app's and the web's hand-written copies of it. A field named
 * otherwise in one of them would be drawn as nothing, and nothing would say so.
 */

const ROOT = join(__dirname, '..', '..', '..');
const read = (...path: string[]): string => readFileSync(join(ROOT, ...path), 'utf8');

const fields = (source: string): string[] => {
  const body = /export interface FamilyLesson \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
  return [...body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/^ {2}(?:readonly )?(\w+)\??:/gm)].map((one) => one[1]!);
};

it('names no lesson field the gateway does not send, and has the four a lesson is marked by', () => {
  const sent = fields(read('src', 'family', 'family-schedule.service.ts'));
  expect(sent.length).toBeGreaterThan(10);
  for (const mine of [fields(read('mobile', 'src', 'services', 'familySchedule.ts')), fields(read('web', 'lib', 'family-schedule.ts'))]) {
    expect(mine.length).toBeGreaterThan(8);
    expect(mine.filter((name) => !sent.includes(name))).toEqual([]);
    expect(mine).toEqual(expect.arrayContaining(['movedFrom', 'supervisedStudy', 'movedHere', 'newRoom']));
  }
});

it.each([['sv', sv], ['en', en]] as const)('marks a lesson in %s with the web’s words', (locale, app) => {
  const web = JSON.parse(read('web', 'messages', `${locale}.json`)).schedule.mark as Record<string, string>;
  for (const key of ['movedFrom', 'study', 'otherGroup', 'newRoom'] as const) expect([key, app.marks[key]]).toEqual([key, web[key]]);
});
