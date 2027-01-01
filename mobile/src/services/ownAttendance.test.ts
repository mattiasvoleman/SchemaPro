import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { en } from '../i18n/en';
import { sv } from '../i18n/sv';
import { attendedIn, fetchOwnAttendanceYear } from './ownAttendance';
import type { AttendanceMark, AttendanceMonth } from './childAttendance';
import { getAccessToken } from './supabase';

jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

/*
 * The pupil's own attendance on the phone: what is asked for, what is refused, and that the app's copy of the answer and
 * its words are the gateway's and the web's.
 */

const fetchMock = jest.fn();

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.example.test';
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
  fetchMock.mockReset();
  (getAccessToken as jest.Mock).mockResolvedValue('jwt-pupil');
});

const answers = (body: unknown): void => {
  fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(body) });
};

const month = { month: '2026-10', lessons: 2, unreported: 0, sums: null, days: [{ date: '2026-10-14', sums: null, lessons: [{ start: '08:00' }] }] };
const view = {
  year: { id: 'y2', name: '2026/27', from: '2026-08-18', to: '2026-10-14' },
  years: [{ id: 'y2', name: '2026/27' }],
  purgedBefore: null,
  marked: 2,
  attended: 1,
  months: [month],
};

describe('fetchOwnAttendanceYear', () => {
  it('asks for today’s läsår without naming one, and tells the HTTP cache not to keep the answer', async () => {
    answers(view);
    await expect(fetchOwnAttendanceYear(null)).resolves.toEqual(view);
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.test/api/v1/attendance/mine/year', {
      method: 'GET',
      headers: { 'X-SchemaPro-Client': 'app', 'Cache-Control': 'no-store', Authorization: 'Bearer jwt-pupil' },
    });
  });

  it('names the läsår chosen', async () => {
    answers(view);
    await fetchOwnAttendanceYear('y 1&x');
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.test/api/v1/attendance/mine/year?yearId=y%201%26x');
  });

  it('takes a school without a läsår, and one that has purged', async () => {
    const none = { ...view, year: null, years: [], purgedBefore: '2026-09-01', marked: 0, attended: 0, months: [] };
    answers(none);
    await expect(fetchOwnAttendanceYear(null)).resolves.toEqual(none);
  });

  it.each([
    ['null', null],
    ['an empty object', {}],
    ['no läsår said', { ...view, year: undefined }],
    ['a läsår without its last day', { ...view, year: { ...view.year, to: undefined } }],
    ['no läsår to choose between', { ...view, years: undefined }],
    ['a läsår to choose without a name', { ...view, years: [{ id: 'y2' }] }],
    ['a purge that is no day', { ...view, purgedBefore: 3 }],
    ['no count', { ...view, marked: undefined }],
    ['no count of those attended', { ...view, attended: null }],
    ['no months', { ...view, months: undefined }],
    ['a month without its days', { ...view, months: [{ month: '2026-10' }] }],
  ])('fails on %s instead of handing it to the screen', async (_, body) => {
    answers(body);
    await expect(fetchOwnAttendanceYear(null)).rejects.toThrow('a form this app does not know');
  });

  it('has no way to the app’s database or secure store, in the service or the screen', () => {
    for (const file of ['ownAttendance.ts', join('..', 'screens', 'student', 'StudentAttendanceScreen.tsx')]) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      const imported = [...source.matchAll(/from '([^']+)'|require\('([^']+)'\)|import\('([^']+)'\)/g)].map((match) => match[1] ?? match[2] ?? match[3]);
      expect(imported.length).toBeGreaterThan(0);
      expect([file, imported.filter((name) => /database|secureTokenStore|sqlite|async-storage|secure-store|file-system|\/sync\//i.test(name!))]).toEqual([file, []]);
    }
  });
});

it('counts a late lesson as one the pupil was at, and neither kind of absence', () => {
  const of = (...marks: AttendanceMark[]): AttendanceMonth => ({
    month: '2026-10',
    lessons: 9,
    unreported: 0,
    sums: null,
    days: [
      { date: '2026-10-14', sums: null, lessons: marks.map((mark) => ({ start: '08:00', end: '08:45', subject: 'Matematik', mark, cover: null })) },
      { date: '2026-10-13', sums: null, lessons: [{ start: '08:00', end: '08:45', subject: 'Matematik', mark: 'LATE', cover: null }] },
    ],
  });
  expect(attendedIn(of('ABSENT', 'EXCUSED', 'LATE'))).toBe(7);
  expect(attendedIn(of())).toBe(9);
});

describe('beside the gateway and the web', () => {
  const ROOT = join(__dirname, '..', '..', '..');
  const read = (...path: string[]): string => readFileSync(join(ROOT, ...path), 'utf8');
  const fields = (source: string): string[] => {
    const body = /export interface OwnAttendanceYear \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
    return [...body.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/^ {2}(?:readonly )?(\w+)\??:/gm)].map((one) => one[1]!);
  };

  it('has the gateway’s fields', () => {
    const mine = fields(read('mobile', 'src', 'services', 'ownAttendance.ts'));
    expect(mine.length).toBeGreaterThan(5);
    expect(mine).toEqual(fields(read('src', 'attendance', 'student-attendance.service.ts')));
  });

  it.each([['sv', sv], ['en', en]] as const)('says in %s what the web says', (locale, app) => {
    const web = JSON.parse(read('web', 'messages', `${locale}.json`)) as Record<string, Record<string, string>>;
    const mine = app.studentAttendance as unknown as Record<string, string>;
    const same = Object.keys(mine).filter((key) => web['studentAttendance']![key] !== undefined);
    expect(same.length).toBeGreaterThan(12);
    for (const key of same) expect([key, mine[key]]).toEqual([key, web['studentAttendance']![key]]);
    expect(mine['purged']).toBe(web['retentionNotice']!['ATTENDANCE']);
    // The plurals are written differently in the two catalogues.
    const [one, other] = /\{lessons, plural, one \{# (.+?)\} other \{# (.+?)\}\}/.exec(web['studentAttendance']!['month']!)!.slice(1);
    const sentence = (noun: string): string => web['studentAttendance']!['month']!.replace(/\{lessons, plural, .*\}\}/, `{count} ${noun}`);
    expect([mine['month_one'], mine['month_other']]).toEqual([sentence(one!), sentence(other!)]);
  });
});
