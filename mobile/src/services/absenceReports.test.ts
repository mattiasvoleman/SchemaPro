import { getAccessToken, getSupabase } from './supabase';
import { ANSWER_WITHIN_MS } from './answerLimit';
import { ApiError } from './api';
import { fetchAbsenceReports, mayWithdraw, removeAbsenceReport, removeErrorKey, reportAbsence, reportErrorKey } from './absenceReports';
import type { AbsenceReportRow } from '../types';

jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

/**
 * A guardian's absence reports, through the real gateway client against a
 * stubbed fetch: the request the gateway receives (URL, method, body) and what
 * the home screen is handed back. Supabase fails the test if asked: the screen
 * read AbsenceReports, and the child's Users row for its school, itself until
 * the read log needed every read of a child to pass the gateway.
 */

const CHILD = '5f0c6a2e-1b7d-4c3e-9a51-2d8e4f6b7c90';
const REPORT = '9b2d7e41-3c5a-4f8b-8e16-7a0c2d4f5e63';
const BASE = 'https://api.example.test/api/v1/absence-reports';

const fetchMock = jest.fn();
const answer = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

const report = (id: string, date: string, createdAt: string) => ({
  id,
  studentId: CHILD,
  reportedById: 'g-1',
  date,
  startTime: null,
  endTime: null,
  type: 'SICK',
  note: null,
  createdAt,
});

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.example.test/';
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
  fetchMock.mockReset();
  (getAccessToken as jest.Mock).mockResolvedValue('jwt-guardian');
  (getSupabase as jest.Mock).mockImplementation(() => {
    throw new Error('Absence reports are the gateway’s to answer, and to log.');
  });
});

describe('fetchAbsenceReports', () => {
  it('asks the gateway, and answers every report in the gateway’s order', async () => {
    // Newest day first, two reports on one day newest first: the order a
    // re-sort by date alone would be free to swap.
    const rows = [
      report('same-day-later', '2026-11-30', '2026-11-29T18:00:00.000Z'),
      report('same-day-earlier', '2026-11-30', '2026-11-29T07:00:00.000Z'),
      ...Array.from({ length: 43 }, (_, i) =>
        report(`r-${i}`, `2026-10-${String(29 - Math.floor(i / 2)).padStart(2, '0')}`, '2026-10-01T08:00:00.000Z'),
      ),
    ];
    fetchMock.mockResolvedValue(answer(200, rows));
    const shown = await fetchAbsenceReports();
    expect(fetchMock).toHaveBeenCalledWith(BASE, {
      method: 'GET',
      // Not kept by the phone's HTTP cache: a report can say that a child is ill.
      headers: { 'X-SchemaPro-Client': 'app', 'Cache-Control': 'no-store', Authorization: 'Bearer jwt-guardian' },
    });
    expect(shown).toEqual(rows);
    expect(getSupabase).not.toHaveBeenCalled();
  });

  it('shows a short answer whole', async () => {
    fetchMock.mockResolvedValue(answer(200, [report('only', '2026-10-14', '2026-10-13T06:00:00.000Z')]));
    await expect(fetchAbsenceReports()).resolves.toHaveLength(1);
  });

  it('throws the gateway’s refusal as it came', async () => {
    fetchMock.mockResolvedValue(answer(503));
    const error = await fetchAbsenceReports().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503 });
  });
});

describe('reportAbsence', () => {
  it('posts the child, the day and the reason, and nothing the gateway derives itself', async () => {
    // The gateway answers the stored day as a timestamp at UTC midnight.
    fetchMock.mockResolvedValue(answer(201, { id: REPORT, studentId: CHILD, date: '2026-10-14T00:00:00.000Z' }));
    await expect(reportAbsence({ studentId: CHILD, date: '2026-10-14', type: 'APPOINTMENT' })).resolves.toEqual({
      id: REPORT,
      studentId: CHILD,
      date: '2026-10-14T00:00:00.000Z',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(BASE);
    expect(init).toMatchObject({
      method: 'POST',
      headers: {
        'X-SchemaPro-Client': 'app',
        Authorization: 'Bearer jwt-guardian',
        'Content-Type': 'application/json',
      },
    });
    // No schoolId and no reportedById: the gateway takes them from the pupil
    // and the bearer. No note, and no hours or last day for one whole day.
    expect(JSON.parse(init.body)).toEqual({ studentId: CHILD, date: '2026-10-14', type: 'APPOINTMENT' });
  });

  it('posts the last day of several, or the two times of a part of one, and never one time alone', async () => {
    fetchMock.mockResolvedValue(answer(201, { id: REPORT, studentId: CHILD, date: '2026-10-14', dates: ['2026-10-14'], alreadyReported: [] }));
    const base = { studentId: CHILD, date: '2026-10-14', type: 'SICK' as const };
    await reportAbsence({ ...base, endDate: '2026-10-16' });
    await reportAbsence({ ...base, startTime: '13:00', endTime: '14:30' });
    await reportAbsence({ ...base, startTime: '13:00' });
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      { ...base, endDate: '2026-10-16' },
      { ...base, startTime: '13:00', endTime: '14:30' },
      base,
    ]);
  });

  it('throws a refusal with its status: another family’s child, a malformed day', async () => {
    fetchMock.mockResolvedValueOnce(answer(403, { message: 'Not a guardian of this student.' }));
    await expect(reportAbsence({ studentId: CHILD, date: '2026-10-14', type: 'SICK' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 403,
    });
    fetchMock.mockResolvedValueOnce(answer(400, { message: 'date must be YYYY-MM-DD.' }));
    await expect(reportAbsence({ studentId: CHILD, date: '14/10', type: 'SICK' })).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
    });
  });
});

describe('reportErrorKey', () => {
  it('names the sentence for each refusal a reader can act on, and the plain one for the rest', () => {
    const refused = (code?: string) => reportErrorKey(new ApiError(400, 'refused', code));
    expect(refused('ABSENCE_REPORT_PAST')).toBe('guardian.passedDay');
    expect(refused('ABSENCE_REPORT_TOO_LONG')).toBe('guardian.tooLong');
    expect(refused('FAMILY_PUPIL_NOT_OF_AGE')).toBe('studentAbsence.notOfAge');
    expect(refused('ABSENCE_REPORT_NO_SCHOOL_DAY')).toBe('guardian.noSchoolDay');
    expect(refused('ABSENCE_ALREADY_REPORTED')).toBe('guardian.alreadyAll');
    expect(refused('REQUEST_NOT_VALID')).toBe('guardian.reportFailed');
    expect(refused()).toBe('guardian.reportFailed');
    expect(reportErrorKey(new Error('offline'))).toBe('guardian.reportFailed');
  });
});

describe('removeAbsenceReport', () => {
  it('deletes the one report by its id, through the gateway', async () => {
    fetchMock.mockResolvedValue(answer(200, { id: REPORT }));
    await expect(removeAbsenceReport(REPORT)).resolves.toEqual({ id: REPORT });
    expect(fetchMock).toHaveBeenCalledWith(`${BASE}/${REPORT}`, {
      method: 'DELETE',
      headers: { 'X-SchemaPro-Client': 'app', Authorization: 'Bearer jwt-guardian' },
      signal: expect.anything(),
    });
  });

  it('gives up on an answer that never comes, and the reader is told that nobody knows', async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockReturnValue(new Promise(() => undefined));
      const gone = removeAbsenceReport(REPORT).catch((error: unknown) => error);
      await jest.advanceTimersByTimeAsync(ANSWER_WITHIN_MS);
      expect(removeErrorKey(await gone)).toBe('guardian.removeUnknown');
      expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps an id inside its own path segment', async () => {
    fetchMock.mockResolvedValue(answer(200, { id: 'x' }));
    await removeAbsenceReport('../leave-requests/x');
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/..%2Fleave-requests%2Fx`);
  });

  it('throws the gateway’s refusal of a past report with its sentence', async () => {
    fetchMock.mockResolvedValue(answer(400, { message: 'Past absence reports cannot be removed.' }));
    await expect(removeAbsenceReport(REPORT)).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      message: 'Past absence reports cannot be removed.',
    });
  });

  it.each([
    [404, { code: 'ABSENCE_REPORT_NOT_FOUND' }, 'guardian.removeGone'],
    [400, { code: 'REQUEST_NOT_VALID', params: { reason: 'PAST_ABSENCE_REPORTS_CANNOT_BE' } }, 'guardian.removePast'],
    [400, { code: 'REQUEST_NOT_VALID', params: { reason: 'OTHER' } }, 'guardian.removeFailed'],
    [403, { code: 'ABSENCE_ONLY_REPORTER' }, 'guardian.removeFailed'],
    [429, {}, 'guardian.removeFailed'],
    [500, {}, 'guardian.removeUnknown'],
  ] as const)('says what a %i %o means for the reader', async (status, problem, says) => {
    fetchMock.mockResolvedValue(answer(status, { message: 'refused', ...problem }));
    expect(removeErrorKey(await removeAbsenceReport(REPORT).catch((error: unknown) => error))).toBe(says);
  });
});

/*
 * Whether the home screen offers a withdrawal. The gateway's removable is its
 * own rule in the school's day, so it decides wherever the phone is: a phone
 * in New York at 20:00 (already tomorrow in Stockholm) or in Bangkok at 03:00
 * (still yesterday there) is offered exactly what the gateway will do. Only
 * an older gateway, without the field, leaves it to the phone's rule.
 */
describe('mayWithdraw', () => {
  const row = (date: string, extra: Partial<AbsenceReportRow> = {}): AbsenceReportRow =>
    ({ ...report('r-1', date, '2026-10-24T06:00:00.000Z'), ...extra }) as AbsenceReportRow;

  it('follows the gateway’s removable over the phone’s day, west and east of Sweden', () => {
    // New York, 20:00 on the 24th: the phone says the 24th, the school is on the 25th.
    expect(mayWithdraw(row('2026-10-24', { removable: false }), 'g-1', '2026-10-24')).toBe(false);
    // Bangkok, 03:00 on the 25th: the phone says the 25th, the school is still on the 24th.
    expect(mayWithdraw(row('2026-10-24', { removable: true }), 'g-1', '2026-10-25')).toBe(true);
  });

  it('never offers another guardian’s report, as the gateway says', () => {
    expect(mayWithdraw(row('2026-10-25', { reportedById: 'g-2', removable: false }), 'g-1', '2026-10-25')).toBe(false);
  });

  it('decides by the reporter and the day against today when the gateway said nothing', () => {
    expect(mayWithdraw(row('2026-10-25'), 'g-1', '2026-10-25')).toBe(true);
    expect(mayWithdraw(row('2026-10-24'), 'g-1', '2026-10-25')).toBe(false);
    expect(mayWithdraw(row('2026-10-25', { reportedById: 'g-2' }), 'g-1', '2026-10-25')).toBe(false);
    expect(mayWithdraw(row('2026-10-25'), null, '2026-10-25')).toBe(false);
  });
});
