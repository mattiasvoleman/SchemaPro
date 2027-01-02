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

const queued = (lessonId: string, over: Partial<PendingAttendanceRecord> = {}): PendingAttendanceRecord[] => [
  { id: 'q', lessonId, studentId: 's1', status: 'late', timestamp: '2026-10-19T08:20:00.000Z', submittedByTeacherId: 't1', retryCount: 0, ...over },
];
const recorded = (studentId: string, status: string, recordedAt: string | null = null) => ({ studentId, status, recordedAt });
const NONE = new Map();

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.example.test';
  jest.mocked(getAccessToken).mockResolvedValue('token');
  jest.mocked(getPendingAttendanceRecords).mockReset().mockResolvedValue([]);
  fetchMock.mockReset();
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
});

it('fills in the reported pupils of a lesson nobody has registered', async () => {
  gateway(REPORTED, UNREGISTERED);

  await expect(fetchPrefill('l-7', 't1')).resolves.toEqual({ reported: new Set(['s1', 's2']), fill: ['s1', 's2'], stored: NONE, storedUnread: false, onlyQueued: false, unread: false });
  expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([`${BASE}/records`, `${BASE}/reported-absences`]);
  for (const [, init] of fetchMock.mock.calls) expect((init as RequestInit).headers).toMatchObject({ 'Cache-Control': 'no-store' });
  expect(getPendingAttendanceRecords).toHaveBeenCalledWith('t1');
});

it('fills in nothing on a lesson somebody has registered, and still says who was reported', async () => {
  gateway(REPORTED, answer(200, { records: [{ studentId: 's9', status: 'PRESENT' }] }));

  await expect(fetchPrefill('l-7', 't1')).resolves.toEqual({ reported: new Set(['s1', 's2']), fill: [], stored: new Map([['s9', 'present']]), storedUnread: false, onlyQueued: false, unread: false });
});

it('fills in nothing on a lesson whose marks this phone has not sent, and another lesson’s queue changes nothing', async () => {
  gateway(REPORTED, UNREGISTERED);

  jest.mocked(getPendingAttendanceRecords).mockResolvedValue(queued('l-7'));
  await expect(fetchPrefill('l-7', 't1')).resolves.toMatchObject({ fill: [], unread: false });

  jest.mocked(getPendingAttendanceRecords).mockResolvedValue(queued('l-8'));
  await expect(fetchPrefill('l-7', 't1')).resolves.toMatchObject({ fill: ['s1', 's2'] });
});

it.each([
  ['the reported absences cannot be read', answer(500, {}), UNREGISTERED, [], false],
  ['the saved marks cannot be read', REPORTED, answer(500, {}), ['s1', 's2'], true],
  // Not an empty register: an answer without the field says nothing about what is saved.
  ['the answer holds no records', REPORTED, answer(200, {}), ['s1', 's2'], true],
])('fills in nothing and says so where %s', async (_when, reported, records, shown, storedUnread) => {
  gateway(reported, records);

  await expect(fetchPrefill('l-7', 't1')).resolves.toEqual({ reported: new Set(shown), fill: [], stored: NONE, storedUnread, onlyQueued: false, unread: true });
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
    await expect(read).resolves.toEqual({ reported: new Set(), fill: [], stored: NONE, storedUnread: true, onlyQueued: false, unread: true });
  } finally {
    jest.useRealTimers();
  }
});

it('fills in nothing and says so where the queue cannot be read', async () => {
  gateway(REPORTED, UNREGISTERED);
  jest.mocked(getPendingAttendanceRecords).mockRejectedValue(new Error('locked'));

  await expect(fetchPrefill('l-7', 't1')).resolves.toMatchObject({ fill: [], storedUnread: true, unread: true });
});

it('gives the marks the gateway holds, in the app’s words, and no UNKNOWN one', async () => {
  gateway(
    REPORTED,
    answer(200, { records: [recorded('s1', 'PRESENT'), recorded('s2', 'ABSENT'), recorded('s3', 'LATE'), recorded('s4', 'EXCUSED'), recorded('s5', 'UNKNOWN')] }),
  );

  const { stored } = await fetchPrefill('l-7', 't1');

  expect([...stored]).toEqual([['s1', 'present'], ['s2', 'absent'], ['s3', 'late'], ['s4', 'excused']]);
});

it.each([
  ['after it was made on the phone', '2026-10-19T08:30:00.000Z', 'present'],
  ['before it was made on the phone', '2026-10-19T08:10:00.000Z', 'late'],
  ['at the same moment', '2026-10-19T08:20:00.000Z', 'late'],
  ['with no time on it', null, 'late'],
])('lays a waiting mark over the gateway’s as the gateway will: one saved %s', async (_when, recordedAt, shown) => {
  gateway(REPORTED, answer(200, { records: [recorded('s1', 'PRESENT', recordedAt)] }));
  jest.mocked(getPendingAttendanceRecords).mockResolvedValue(queued('l-7'));

  const { stored } = await fetchPrefill('l-7', 't1');

  expect([...stored]).toEqual([['s1', shown]]);
});

it('shows a waiting mark, not a refused one or another lesson’s, and the latest of two', async () => {
  gateway(REPORTED, UNREGISTERED);
  jest.mocked(getPendingAttendanceRecords).mockResolvedValue([
    ...queued('l-7', { status: 'absent', timestamp: '2026-10-19T08:15:00.000Z' }),
    ...queued('l-7', { id: 'q2' }),
    ...queued('l-7', { id: 'q3', studentId: 's2', retryCount: 5 }),
    ...queued('l-8', { id: 'q4', studentId: 's3' }),
  ]);

  const { stored, fill } = await fetchPrefill('l-7', 't1');

  expect([...stored]).toEqual([['s1', 'late']]);
  expect(fill).toEqual([]);
});

it('shows a waiting mark the gateway has turned away fewer times than it takes to give it up', async () => {
  gateway(REPORTED, UNREGISTERED);
  jest.mocked(getPendingAttendanceRecords).mockResolvedValue(queued('l-7', { retryCount: 4 }));

  const { stored } = await fetchPrefill('l-7', 't1');

  expect([...stored]).toEqual([['s1', 'late']]);
});

it('gives what waits on the phone where the gateway’s marks cannot be read, and says they are unread', async () => {
  gateway(REPORTED, answer(500, {}));
  jest.mocked(getPendingAttendanceRecords).mockResolvedValue(queued('l-7'));

  const { stored, storedUnread, onlyQueued } = await fetchPrefill('l-7', 't1');

  expect([...stored]).toEqual([['s1', 'late']]);
  expect([storedUnread, onlyQueued]).toEqual([true, true]);
});

it('does not say that what is shown only waits where the gateway was read and the queue was not', async () => {
  gateway(REPORTED, answer(200, { records: [{ studentId: 's9', status: 'PRESENT', recordedAt: null }] }));
  jest.mocked(getPendingAttendanceRecords).mockRejectedValue(new Error('locked'));

  await expect(fetchPrefill('l-7', 't1')).resolves.toMatchObject({ storedUnread: true, onlyQueued: false });
});
