import { getAccessToken } from './supabase';
import { ANSWER_WITHIN_MS } from './answerLimit';
import { fetchOpenLessons, type OpenLesson } from './openLessons';

jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

/** The open lessons, through the real gateway client against a stubbed fetch. Under TZ=UTC. */

const fetchMock = jest.fn();
const answer = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

const lesson = (lessonId: string, startsAt: string): OpenLesson => ({
  lessonId,
  date: startsAt.slice(0, 10),
  startsAt,
  endsAt: startsAt,
  subjectName: 'Matematik',
  groupName: '7A',
  overdue: false,
});

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.example.test';
  jest.mocked(getAccessToken).mockResolvedValue('token');
  fetchMock.mockReset();
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
});

it('asks for the caller’s own, keeping nothing, and orders them oldest first', async () => {
  fetchMock.mockResolvedValue(
    answer(200, {
      openAfterDays: 2,
      open: [lesson('c', '2026-10-16T08:00:00.000Z'), lesson('b', '2026-10-12T08:00:00.000Z'), lesson('a', '2026-10-12T08:00:00.000Z')],
      week: {},
    }),
  );

  await expect(fetchOpenLessons()).resolves.toEqual({
    openAfterDays: 2,
    open: [lesson('a', '2026-10-12T08:00:00.000Z'), lesson('b', '2026-10-12T08:00:00.000Z'), lesson('c', '2026-10-16T08:00:00.000Z')],
  });
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(url).toBe('https://api.example.test/api/v1/reporting-rate/mine');
  expect((init as RequestInit).headers).toMatchObject({ 'Cache-Control': 'no-store', Authorization: 'Bearer token' });
});

it('says nothing on a gateway that has no such route, and fails on every other refusal', async () => {
  fetchMock.mockResolvedValue(answer(404, { message: 'Cannot GET /api/v1/reporting-rate/mine' }));
  await expect(fetchOpenLessons()).resolves.toBeNull();

  fetchMock.mockResolvedValue(answer(404, { message: 'Nej', code: 'SOMETHING' }));
  await expect(fetchOpenLessons()).rejects.toMatchObject({ status: 404, code: 'SOMETHING' });

  fetchMock.mockResolvedValue(answer(500, {}));
  await expect(fetchOpenLessons()).rejects.toMatchObject({ status: 500 });
});

it('gives up a read that is not answered', async () => {
  jest.useFakeTimers();
  try {
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    const failed = expect(fetchOpenLessons()).rejects.toThrow('No answer in time.');
    await jest.advanceTimersByTimeAsync(ANSWER_WITHIN_MS);
    await failed;
  } finally {
    jest.useRealTimers();
  }
});
