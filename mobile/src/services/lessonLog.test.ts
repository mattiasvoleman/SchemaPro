import { getAccessToken } from './supabase';
import { fetchLessonLog, fieldsOfLog, logChanged, saveLessonLog, textLength, type LogText } from './lessonLog';
import { ANSWER_WITHIN_MS } from './answerLimit';

jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

/**
 * Ämne och läxa through the real gateway client against a stubbed fetch: what
 * the gateway receives, and what the screen is told for each way a save can go.
 */

const fetchMock = jest.fn();

const URL = 'https://api.test/api/v1/lesson-logs/lessons/l-1';
const answer = (status: number, body: unknown = {}) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

const log = (over: Partial<LogText> = {}): LogText => ({
  topic: 'Bråk',
  homework: 'Sidan 12',
  homeworkDueDate: '2026-10-21',
  writtenBy: 'Anna Berg',
  updatedAt: '2026-10-14T07:00:00.000Z',
  ...over,
});

const view = (over: Partial<LogText> | null) => ({
  lesson: { id: 'l-1', date: '2026-10-14', start: '08:00', end: '09:00', status: 'SCHEDULED', subject: 'Matematik', groups: ['7A'], room: 'A1' },
  may: { writeLog: true },
  log: over === null ? null : log(over),
});

/** The requests as they left: method, address and body. */
const asked = () =>
  fetchMock.mock.calls.map(([url, init]) => ({ method: init.method, url, body: init.body === undefined ? undefined : JSON.parse(init.body) }));

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.test/';
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
  fetchMock.mockReset();
  (getAccessToken as jest.Mock).mockResolvedValue('token');
});

describe('the form’s own reading', () => {
  it('holds what the log says, and nothing where there is none', () => {
    expect(fieldsOfLog(log())).toEqual({ topic: 'Bråk', homework: 'Sidan 12', due: '2026-10-21' });
    expect(fieldsOfLog(null)).toEqual({ topic: '', homework: '', due: null });
  });

  it.each([
    ['nothing typed over nothing', null, { topic: '', homework: '  \n', due: null }, false],
    ['a date with no homework', null, { topic: '', homework: '', due: '2026-10-21' }, false],
    ['spaces around the saved text', log(), { topic: ' Bråk ', homework: 'Sidan 12\n', due: '2026-10-21' }, false],
    ['another topic', log(), { topic: 'Procent', homework: 'Sidan 12', due: '2026-10-21' }, true],
    ['the date removed', log(), { topic: 'Bråk', homework: 'Sidan 12', due: null }, true],
    ['both texts emptied', log(), { topic: '', homework: '', due: '2026-10-21' }, true],
  ])('%s', (_what, saved, fields, changed) => {
    expect(logChanged(saved, fields)).toBe(changed);
  });

  it('counts characters as the database does', () => {
    expect(textLength('å🙂')).toBe(2);
  });
});

describe('fetchLessonLog', () => {
  it('asks for the lesson past any kept answer', async () => {
    fetchMock.mockResolvedValue(answer(200, view({})));
    await expect(fetchLessonLog('l-1')).resolves.toMatchObject({ may: { writeLog: true } });
    expect(fetchMock.mock.calls[0][0]).toBe(URL);
    expect(fetchMock.mock.calls[0][1].headers['Cache-Control']).toBe('no-store');
  });
});

describe('saveLessonLog', () => {
  const fields = { topic: 'Bråk\noch procent', homework: ' Sidan 14 ', due: '2026-10-21' };

  it('writes the whole log over the version the form read, and leaves an unchanged date unnamed', async () => {
    fetchMock.mockResolvedValue(answer(200, { log: log({ topic: 'Bråk och procent', homework: 'Sidan 14' }) }));
    await expect(saveLessonLog('l-1', log(), fields)).resolves.toMatchObject({ kind: 'SAVED' });
    expect(asked()).toEqual([
      { method: 'PUT', url: URL, body: { topic: 'Bråk och procent', homework: 'Sidan 14', basis: '2026-10-14T07:00:00.000Z' } },
    ]);
  });

  it.each([
    ['a new date', log(), '2026-10-28', { homeworkDueDate: '2026-10-28' }],
    ['a removed date', log(), null, { homeworkDueDate: null }],
    ['a first date', null, '2026-10-21', { homeworkDueDate: '2026-10-21' }],
  ])('names %s', async (_what, saved, due, expected) => {
    fetchMock.mockResolvedValue(answer(200, { log: log() }));
    await saveLessonLog('l-1', saved, { topic: 'Bråk', homework: 'Sidan 12', due });
    expect(asked()[0]!.body).toMatchObject(expected);
  });

  it.each([
    [403, 'LESSON_LOG_NOT_YOURS', 'lessonLog.notYours'],
    [400, 'LESSON_LOG_DUE_BEFORE_LESSON', 'lessonLog.dueBeforeLesson'],
    [404, 'LESSON_NOT_FOUND', 'lessonLog.notFound'],
    [429, undefined, 'lessonLog.notNow'],
    [409, 'WRITE_CONFLICT', 'lessonLog.notNow'],
    [409, 'PUBLISH_IN_PROGRESS', 'lessonLog.notNow'],
  ])('words a refusal (%s %s) without reading again', async (status, code, message) => {
    fetchMock.mockResolvedValue(answer(status as number, code ? { code } : {}));
    await expect(saveLessonLog('l-1', log(), fields)).resolves.toEqual({ kind: 'REFUSED', message });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the id one segment of the path, whatever the screen’s address held', async () => {
    fetchMock.mockResolvedValue(answer(200, { log: log() }));
    await saveLessonLog('../family?x=1', log(), fields);
    expect(asked()[0]!.url).toContain('/api/v1/lesson-logs/lessons/..%2Ffamily%3Fx%3D1');
  });

  it('says there was no log where there was none, so that a colleague’s first one is not written over', async () => {
    fetchMock.mockResolvedValue(answer(200, { log: log() }));
    await saveLessonLog('l-1', null, { topic: 'Bråk', homework: '', due: null });
    expect(asked()[0]!.body).toMatchObject({ basis: null });
  });

  it('takes a 408 for no answer, not for a refusal', async () => {
    fetchMock.mockResolvedValueOnce(answer(408));
    fetchMock.mockResolvedValueOnce(answer(200, view({})));
    await expect(saveLessonLog('l-1', log(), fields)).resolves.toEqual({ kind: 'NOT_SAVED' });
  });

  it('says somebody else has written where the log says something else', async () => {
    fetchMock.mockResolvedValueOnce(answer(409, { code: 'LESSON_LOG_STALE' }));
    fetchMock.mockResolvedValueOnce(answer(200, view({ topic: 'Geometri' })));
    await expect(saveLessonLog('l-1', log(), fields)).resolves.toEqual({ kind: 'STALE' });
  });

  it('says nobody knows after a 409 where the lesson cannot be read: an earlier save may be what is in the way', async () => {
    fetchMock.mockResolvedValueOnce(answer(409, { code: 'LESSON_LOG_STALE' }));
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    await expect(saveLessonLog('l-1', log(), fields)).resolves.toEqual({ kind: 'UNKNOWN' });
  });

  it('says saved where the version that is in the way is the form’s own', async () => {
    fetchMock.mockResolvedValueOnce(answer(409, { code: 'LESSON_LOG_STALE' }));
    fetchMock.mockResolvedValueOnce(answer(200, view({ topic: 'Bråk och procent', homework: 'Sidan 14' })));
    await expect(saveLessonLog('l-1', log(), fields)).resolves.toMatchObject({ kind: 'SAVED', log: { topic: 'Bråk och procent' } });
  });

  describe.each([
    ['no answer at all', () => fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'))],
    ['a server error', () => fetchMock.mockResolvedValueOnce(answer(502))],
  ])('after %s', (_name, fail) => {
    it('says saved where the text is there', async () => {
      fail();
      fetchMock.mockResolvedValueOnce(answer(200, view({ topic: 'Bråk och procent', homework: 'Sidan 14' })));
      await expect(saveLessonLog('l-1', log(), fields)).resolves.toMatchObject({ kind: 'SAVED' });
    });

    it('says not saved where it is not', async () => {
      fail();
      fetchMock.mockResolvedValueOnce(answer(200, view({})));
      await expect(saveLessonLog('l-1', log(), fields)).resolves.toEqual({ kind: 'NOT_SAVED' });
    });

    it('says nobody knows where the lesson cannot be read either', async () => {
      fail();
      fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
      await expect(saveLessonLog('l-1', log(), fields)).resolves.toEqual({ kind: 'UNKNOWN' });
    });
  });

  it('says saved for a removal that went in', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    fetchMock.mockResolvedValueOnce(answer(200, view(null)));
    await expect(saveLessonLog('l-1', log(), { topic: '', homework: '', due: null })).resolves.toEqual({ kind: 'SAVED', log: null });
  });

  it('gives up on a silent save after the time limit and reads the lesson', async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))));
      fetchMock.mockResolvedValueOnce(answer(200, view({})));
      const outcome = saveLessonLog('l-1', log(), fields);
      await jest.advanceTimersByTimeAsync(ANSWER_WITHIN_MS);
      await expect(outcome).resolves.toEqual({ kind: 'NOT_SAVED' });
      expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});
