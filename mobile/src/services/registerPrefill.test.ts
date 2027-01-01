import { getAccessToken } from './supabase';
import { getPendingAttendanceRecords } from './database/localDatabase';
import { fetchPrefill } from './registerPrefill';
import { ANSWER_WITHIN_MS } from './answerLimit';
import type { PendingAttendanceRecord } from '../types';

jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));
jest.mock('./database/localDatabase', () => ({ getPendingAttendanceRecords: jest.fn() }));

/** What the register is filled with, through the real gateway client against a stubbed fetch. */

const BASE = 'https://api.example.test/api/v1/attendance/lessons/l-7';

const fetchMock = jest.fn();
const answer = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

/** What each of the two reads answers. */
function gateway(reported: ReturnType<typeof answer>, records: ReturnType<typeof answer>): void {
  fetchMock.mockImplementation(async (url: string) => (url.endsWith('/reported-absences') ? reported : records));
}

const REPORTED = answer(200, { studentIds: ['s1', 's2'] });
const UNREGISTERED = answer(200, { records: [] });

const queued = (lessonId: string) => [{ id: 'q', lessonId, studentId: 's1' }] as unknown as PendingAttendanceRecord[];

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.example.test';
  jest.mocked(getAccessToken).mockResolvedValue('token');
  jest.mocked(getPendingAttendanceRecords).mockReset().mockResolvedValue([]);
  fetchMock.mockReset();
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
});

it('fills in the reported pupils of a lesson nobody has registered', async () => {
  gateway(REPORTED, UNREGISTERED);

  await expect(fetchPrefill('l-7', 't1')).resolves.toEqual({ reported: new Set(['s1', 's2']), fill: ['s1', 's2'], unread: false });
  expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([`${BASE}/records`, `${BASE}/reported-absences`]);
  for (const [, init] of fetchMock.mock.calls) expect((init as RequestInit).headers).toMatchObject({ 'Cache-Control': 'no-store' });
  expect(getPendingAttendanceRecords).toHaveBeenCalledWith('t1');
});

it('fills in nothing on a lesson somebody has registered, and still says who was reported', async () => {
  gateway(REPORTED, answer(200, { records: [{ studentId: 's9', status: 'PRESENT' }] }));

  await expect(fetchPrefill('l-7', 't1')).resolves.toEqual({ reported: new Set(['s1', 's2']), fill: [], unread: false });
});

it('fills in nothing on a lesson whose marks this phone has not sent, and another lesson’s queue changes nothing', async () => {
  gateway(REPORTED, UNREGISTERED);

  jest.mocked(getPendingAttendanceRecords).mockResolvedValue(queued('l-7'));
  await expect(fetchPrefill('l-7', 't1')).resolves.toMatchObject({ fill: [], unread: false });

  jest.mocked(getPendingAttendanceRecords).mockResolvedValue(queued('l-8'));
  await expect(fetchPrefill('l-7', 't1')).resolves.toMatchObject({ fill: ['s1', 's2'] });
});

it.each([
  ['the reported absences cannot be read', answer(500, {}), UNREGISTERED, []],
  ['whether the lesson is registered cannot be read', REPORTED, answer(500, {}), ['s1', 's2']],
])('fills in nothing and says so where %s', async (_when, reported, records, shown) => {
  gateway(reported, records);

  await expect(fetchPrefill('l-7', 't1')).resolves.toEqual({ reported: new Set(shown), fill: [], unread: true });
});

it('counts a lesson with only UNKNOWN rows as one nobody has registered, and one real mark among them as registered', async () => {
  gateway(REPORTED, answer(200, { records: [{ studentId: 's9', status: 'UNKNOWN' }] }));
  await expect(fetchPrefill('l-7', 't1')).resolves.toMatchObject({ fill: ['s1', 's2'], unread: false });

  gateway(REPORTED, answer(200, { records: [{ studentId: 's9', status: 'UNKNOWN' }, { studentId: 's8', status: 'PRESENT' }] }));
  await expect(fetchPrefill('l-7', 't1')).resolves.toMatchObject({ fill: [], unread: false });
});

it('gives a read that is not answered up, and says so', async () => {
  jest.useFakeTimers();
  try {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    const read = fetchPrefill('l-7', 't1');
    await jest.advanceTimersByTimeAsync(ANSWER_WITHIN_MS);
    await expect(read).resolves.toEqual({ reported: new Set(), fill: [], unread: true });
  } finally {
    jest.useRealTimers();
  }
});

it('fills in nothing and says so where the queue cannot be read', async () => {
  gateway(REPORTED, UNREGISTERED);
  jest.mocked(getPendingAttendanceRecords).mockRejectedValue(new Error('locked'));

  await expect(fetchPrefill('l-7', 't1')).resolves.toMatchObject({ fill: [], unread: true });
});
