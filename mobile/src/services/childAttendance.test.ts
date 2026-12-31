import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getAccessToken } from './supabase';
import { fetchChildAttendance, hasAbsence, type AttendanceMark, type AttendanceMonth } from './childAttendance';

jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

/*
 * The child's attendance on the phone (N1): what is asked for, and that no file
 * of it can write it down. The phone has two places to write, the app's database
 * and its secure store, and the HTTP cache under fetch besides.
 */

const fetchMock = jest.fn();

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.example.test';
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ state: 'NOT_SHARED' }), text: async () => '{"state":"NOT_SHARED"}' });
  (getAccessToken as jest.Mock).mockResolvedValue('jwt-guardian');
});

describe('fetchChildAttendance', () => {
  it('asks the gateway for one child, and tells the HTTP cache not to keep the answer', async () => {
    await expect(fetchChildAttendance('c 1&x')).resolves.toEqual({ state: 'NOT_SHARED' });
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.test/api/v1/family/attendance?studentId=c%201%26x', {
      method: 'GET',
      headers: { 'X-SchemaPro-Client': 'app', 'Cache-Control': 'no-store', Authorization: 'Bearer jwt-guardian' },
    });
  });

  it('has no way to the app’s database or secure store, in the service or the screen', () => {
    const files = ['childAttendance.ts', join('..', 'screens', 'guardian', 'ChildAttendanceScreen.tsx')];
    for (const file of files) {
      const source = readFileSync(join(__dirname, file), 'utf8');
      const imported = [...source.matchAll(/from '([^']+)'|require\('([^']+)'\)|import\('([^']+)'\)/g)].map((match) => match[1] ?? match[2] ?? match[3]);
      expect(imported.length).toBeGreaterThan(0);
      expect([file, imported.filter((name) => /database|secureTokenStore|sqlite|async-storage|secure-store|file-system|\/sync\//i.test(name!))]).toEqual([file, []]);
    }
  });
});

describe('hasAbsence', () => {
  const month = (...marks: AttendanceMark[]): AttendanceMonth => ({
    month: '2026-10',
    lessons: 10,
    unreported: 0,
    sums: null,
    days: [{ date: '2026-10-14', sums: null, lessons: marks.map((mark) => ({ start: '08:00', end: '08:45', subject: 'Matematik', mark, cover: null })) }],
  });

  it.each(['ABSENT', 'EXCUSED', 'LATE'] as const)('counts %s', (mark) => {
    expect(hasAbsence(month('NOT_REPORTED', mark))).toBe(true);
  });

  it('does not take a lesson nobody reported for an absence', () => {
    expect(hasAbsence(month('NOT_REPORTED', 'NOT_REPORTED_YET'))).toBe(false);
    expect(hasAbsence({ ...month(), days: [] })).toBe(false);
  });
});
