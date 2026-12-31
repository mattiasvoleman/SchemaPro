import { getAccessToken } from './supabase';
import {
  ANSWER_WITHIN_MS,
  endProblem,
  fetchOwnAbsences,
  fetchSelfReport,
  fieldsOfAbsence,
  mayWithdraw,
  offeredReasons,
  periodText,
  preselectedReason,
  reasonName,
  sendEnd,
  sendReport,
  sendWithdraw,
  type AbsenceReason,
  type OwnAbsence,
  type SickReport,
} from './ownAbsence';
import { translatorFor } from '../i18n';

jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

/**
 * The teacher's own absence, through the real gateway client against a stubbed
 * fetch: what the gateway receives, and what the screen is told for each way a
 * request can go. Under TZ=UTC, so a stored period reads back as its fields.
 */

const ME = 'u-1';
const BASE = 'https://api.example.test/api/v1/teacher-absences';

const fetchMock = jest.fn();
const answer = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

/** What was asked, in order: method, URL and body. */
const asked = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    method: (init as RequestInit).method,
    url: url as string,
    body: (init as RequestInit).body === undefined ? undefined : (JSON.parse((init as RequestInit).body as string) as unknown),
  }));

const absence = (over: Partial<OwnAbsence> = {}): OwnAbsence => ({
  id: 'a1',
  startsAt: '2026-10-14T00:00:00.000Z',
  endsAt: '2026-10-15T00:00:00.000Z',
  reasonId: null,
  status: 'ACTIVE',
  phase: 'ONGOING',
  createdAt: '2026-10-14T06:30:00.000Z',
  counts: { covered: 0, cancelled: 0, handled: 0 },
  ...over,
});

const report: SickReport = { userId: ME, from: '2026-10-14', to: '2026-10-14', startTime: null, endTime: null, reasonId: null };

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.example.test/';
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
  fetchMock.mockReset();
  (getAccessToken as jest.Mock).mockResolvedValue('jwt-teacher');
});

afterEach(() => jest.useRealTimers());

describe('what is read', () => {
  it('asks for the person’s own absences, not to be kept on the phone', async () => {
    fetchMock.mockResolvedValue(answer(200, [absence()]));
    await expect(fetchOwnAbsences(ME)).resolves.toEqual([absence()]);
    expect(fetchMock.mock.calls[0]![0]).toBe(`${BASE}?userId=u-1`);
    expect((fetchMock.mock.calls[0]![1] as { headers: Record<string, string> }).headers['Cache-Control']).toBe('no-store');
  });

  it('lets a teacher report only where the school says so', async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { teacherSelfReport: true }));
    await expect(fetchSelfReport()).resolves.toBe(true);
    fetchMock.mockResolvedValueOnce(answer(200, {}));
    await expect(fetchSelfReport()).resolves.toBe(false);
  });
});

describe('the reasons', () => {
  const reason = (id: string, builtin: string | null, over: Partial<AbsenceReason> = {}): AbsenceReason => ({
    id,
    builtin,
    label: null,
    sortOrder: 10,
    archived: false,
    ...over,
  });

  it('offers the ones not archived, in the school’s order', () => {
    const list = [reason('b', 'OTHER', { sortOrder: 50 }), reason('a', 'SICK'), reason('c', 'CHILD_CARE', { archived: true })];
    expect(offeredReasons(list).map((one) => one.id)).toEqual(['a', 'b']);
  });

  it('preselects the built-in illness by its key, never a school’s own called the same', () => {
    expect(preselectedReason([reason('own', null, { label: 'Sjukdom' }), reason('sick', 'SICK')])).toBe('sick');
    expect(preselectedReason([reason('own', null, { label: 'Sjukdom' })])).toBeNull();
    expect(preselectedReason([reason('sick', 'SICK', { archived: true })])).toBeNull();
  });

  it('names a built-in in the reader’s language and a school’s own by its label', () => {
    expect(reasonName(reason('a', 'SICK'), translatorFor('en'))).toBe('Illness');
    expect(reasonName(reason('a', null, { label: 'Jourdag' }), translatorFor('sv'))).toBe('Jourdag');
    expect(reasonName(undefined, translatorFor('sv'))).toBe('Ej angiven');
  });
});

describe('periods', () => {
  it('reads a stored period back as the days and times it was given', () => {
    expect(fieldsOfAbsence(absence())).toEqual({ from: '2026-10-14', to: '2026-10-14', startTime: null, endTime: null });
    expect(fieldsOfAbsence(absence({ startsAt: '2026-10-14T10:00:00.000Z', endsAt: '2026-10-16T12:30:00.000Z' }))).toEqual({
      from: '2026-10-14',
      to: '2026-10-16',
      startTime: '10:00',
      endTime: '12:30',
    });
  });

  it('writes a period as a person says it', () => {
    const day = { from: '2026-10-14', to: '2026-10-14', startTime: null, endTime: null };
    expect(periodText(day, 'sv')).toBe('onsdag 14 oktober');
    expect(periodText({ ...day, startTime: '12:00' }, 'sv')).toBe('onsdag 14 oktober 12:00–24:00');
    expect(periodText({ ...day, to: '2026-10-16' }, 'sv')).toBe('onsdag 14 oktober – fredag 16 oktober');
  });

  it('offers a withdrawal before it starts, or within the hour while nothing is decided', () => {
    const now = Date.parse('2026-10-14T07:00:00.000Z');
    expect(mayWithdraw(absence(), now)).toBe(true);
    expect(mayWithdraw(absence({ counts: { covered: 1, cancelled: 0, handled: 0 } }), now)).toBe(false);
    expect(mayWithdraw(absence({ passCounts: { covered: 0, handled: 1 } }), now)).toBe(false);
    expect(mayWithdraw(absence({ createdAt: '2026-10-14T05:59:00.000Z' }), now)).toBe(false);
    expect(mayWithdraw(absence({ startsAt: '2026-10-15T00:00:00.000Z', createdAt: '2026-10-01T00:00:00.000Z' }), now)).toBe(true);
    expect(mayWithdraw(absence({ status: 'WITHDRAWN' }), now)).toBe(false);
  });

  it('ends an absence only earlier than it ends, and not before now', () => {
    const now = new Date('2026-10-14T07:00:00.000Z');
    expect(endProblem(absence(), now, now)).toBeNull();
    expect(endProblem(absence(), new Date('2026-10-15T00:00:00.000Z'), now)).toBe('absence.endAfter');
    expect(endProblem(absence(), new Date('2026-10-14T06:00:00.000Z'), now)).toBe('absence.endPast');
  });
});

describe('sendReport', () => {
  it('sends the days alone for a whole day, and times and reason where they are given', async () => {
    fetchMock.mockResolvedValue(answer(201, absence()));
    await expect(sendReport(report)).resolves.toEqual({ kind: 'REGISTERED' });
    await sendReport({ ...report, startTime: '10:00', endTime: '12:00', reasonId: 'r1' });
    expect(asked()).toEqual([
      { method: 'POST', url: BASE, body: { userId: ME, from: '2026-10-14', to: '2026-10-14' } },
      { method: 'POST', url: BASE, body: { userId: ME, from: '2026-10-14', to: '2026-10-14', startTime: '10:00', endTime: '12:00', reasonId: 'r1' } },
    ]);
  });

  it('says which period is registered already', async () => {
    fetchMock.mockResolvedValue(
      answer(409, {
        code: 'ABSENCE_OVERLAPS',
        params: { otherAbsenceId: 'a0', startsAt: '2026-10-14T00:00:00.000Z', endsAt: '2026-10-17T00:00:00.000Z' },
      }),
    );
    await expect(sendReport(report)).resolves.toEqual({
      kind: 'ALREADY',
      otherId: 'a0',
      fields: { from: '2026-10-14', to: '2026-10-16', startTime: null, endTime: null },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [403, 'ABSENCE_SELF_REPORT_OFF', 'absence.selfReportOff'],
    [400, 'ABSENCE_TOO_FAR_BACK', 'absence.fromToday'],
    [400, 'ABSENCE_RANGE', 'absence.badRange'],
    [400, 'ABSENCE_REASON', 'absence.reasonGone'],
    [429, undefined, 'absence.notNow'],
    [409, 'PUBLISH_IN_PROGRESS', 'absence.notNow'],
    [409, 'WRITE_CONFLICT', 'absence.notNow'],
  ])('words a refusal (%s %s) without asking the list', async (status, code, message) => {
    fetchMock.mockResolvedValue(answer(status as number, code ? { code } : {}));
    await expect(sendReport(report)).resolves.toEqual({ kind: 'REFUSED', message });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends nothing without a bearer', async () => {
    (getAccessToken as jest.Mock).mockResolvedValue(null);
    await expect(sendReport(report)).resolves.toEqual({ kind: 'REFUSED', message: 'absence.refused' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe.each([
    ['no answer at all', () => fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'))],
    ['a server error', () => fetchMock.mockResolvedValueOnce(answer(502))],
    ['a request the server gave up on', () => fetchMock.mockResolvedValueOnce(answer(408))],
  ])('after %s', (_name, fail) => {
    it('says registered where the list has the period', async () => {
      fail();
      fetchMock.mockResolvedValueOnce(answer(200, [absence()]));
      await expect(sendReport(report)).resolves.toEqual({ kind: 'REGISTERED' });
      expect(asked()[1]).toEqual({ method: 'GET', url: `${BASE}?userId=u-1&includeEnded=true&from=2026-10-14`, body: undefined });
    });

    it('says registered where the period is over by now', async () => {
      fail();
      fetchMock.mockResolvedValueOnce(answer(200, [absence({ startsAt: '2026-10-14T08:00:00.000Z', endsAt: '2026-10-14T12:00:00.000Z', phase: 'ENDED' })]));
      await expect(sendReport({ ...report, startTime: '08:00', endTime: '12:00' })).resolves.toEqual({ kind: 'REGISTERED' });
      expect(asked()[1]!.url).toContain('includeEnded=true');
    });

    it('does not say registered for a withdrawn row, which the ended ones bring along', async () => {
      fail();
      fetchMock.mockResolvedValueOnce(answer(200, [absence({ status: 'WITHDRAWN', phase: 'WITHDRAWN' })]));
      await expect(sendReport(report)).resolves.toEqual({ kind: 'NOT_REGISTERED' });
    });

    it('says not registered where the list does not have it', async () => {
      fail();
      fetchMock.mockResolvedValueOnce(answer(200, [absence({ startsAt: '2026-10-20T00:00:00.000Z', endsAt: '2026-10-21T00:00:00.000Z' })]));
      await expect(sendReport(report)).resolves.toEqual({ kind: 'NOT_REGISTERED' });
    });

    it.each([
      // A whole day in Stockholm, read by a phone on another clock.
      ['the same day, reading otherwise', '2026-10-13T22:00:00.000Z', '2026-10-14T22:00:00.000Z'],
      ['part of the same day', '2026-10-14T08:00:00.000Z', '2026-10-14T12:00:00.000Z'],
      ['the day after', '2026-10-15T00:00:00.000Z', '2026-10-16T00:00:00.000Z'],
      ['the day before', '2026-10-13T00:00:00.000Z', '2026-10-14T00:00:00.000Z'],
    ])('says nobody knows where the list has an absence on %s', async (_what, startsAt, endsAt) => {
      fail();
      fetchMock.mockResolvedValueOnce(answer(200, [absence({ startsAt, endsAt })]));
      await expect(sendReport(report)).resolves.toEqual({ kind: 'UNKNOWN' });
    });

    it('says nobody knows where the list cannot be read either', async () => {
      fail();
      fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
      await expect(sendReport(report)).resolves.toEqual({ kind: 'UNKNOWN' });
    });
  });

  it('gives up waiting after the time limit, aborts the request and asks the list', async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementationOnce(() => new Promise(() => undefined));
    fetchMock.mockResolvedValueOnce(answer(200, []));
    const outcome = sendReport(report);
    await jest.advanceTimersByTimeAsync(ANSWER_WITHIN_MS - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(outcome).resolves.toEqual({ kind: 'NOT_REGISTERED' });
    expect((fetchMock.mock.calls[0]![1] as { signal: AbortSignal }).signal.aborted).toBe(true);
  });
});

describe('ending and withdrawing', () => {
  const at = new Date('2026-10-14T12:00:00.000Z');

  it('posts the end and the withdrawal', async () => {
    fetchMock.mockResolvedValue(answer(200, absence()));
    await expect(sendEnd(ME, absence(), at, 'absence.endHasDecisions')).resolves.toEqual({ kind: 'DONE' });
    await expect(sendWithdraw(ME, 'a1', 'absence.withdrawHasDecisions')).resolves.toEqual({ kind: 'DONE' });
    expect(asked()).toEqual([
      { method: 'POST', url: `${BASE}/a1/end`, body: { at: '2026-10-14T12:00:00.000Z' } },
      { method: 'POST', url: `${BASE}/a1/withdraw`, body: {} },
    ]);
  });

  it.each([
    ['ABSENCE_HAS_DECISIONS', 'absence.withdrawHasDecisions'],
    ['ABSENCE_HAS_HELD_DECISIONS', 'absence.heldDecisions'],
    ['ABSENCE_WITHDRAW_TOO_LATE', 'absence.withdrawTooLate'],
    ['ABSENCE_WITHDRAWN', 'absence.gone'],
    ['SOMETHING_ELSE', 'absence.changeRefused'],
  ])('words a refused change (%s)', async (code, message) => {
    fetchMock.mockResolvedValue(answer(409, { code }));
    await expect(sendWithdraw(ME, 'a1', 'absence.withdrawHasDecisions')).resolves.toEqual({ kind: 'REFUSED', message });
  });

  it.each([[429, undefined], [409, 'PUBLISH_IN_PROGRESS'], [409, 'WRITE_CONFLICT']])('says to try again after %s %s', async (status, code) => {
    fetchMock.mockResolvedValue(answer(status as number, code ? { code } : {}));
    await expect(sendWithdraw(ME, 'a1', 'absence.withdrawHasDecisions')).resolves.toEqual({ kind: 'REFUSED', message: 'absence.changeNotNow' });
  });

  it('after no answer, counts an end earlier than it stood as done, whatever the phone’s clock says', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    // The phone is half an hour behind the school: the end the gateway kept is later than the one the phone asked for.
    fetchMock.mockResolvedValueOnce(answer(200, [absence({ endsAt: '2026-10-14T12:30:00.000Z', phase: 'ENDED' })]));
    await expect(sendEnd(ME, absence(), at, 'absence.endHasDecisions')).resolves.toEqual({ kind: 'DONE' });
  });

  it('after no answer, reads the ended and withdrawn ones too and says what the row says', async () => {
    const lost = () => fetchMock.mockRejectedValueOnce(new TypeError('Network request failed'));
    lost();
    fetchMock.mockResolvedValueOnce(answer(200, [absence({ endsAt: '2026-10-14T12:01:00.000Z', phase: 'ENDED' })]));
    await expect(sendEnd(ME, absence(), at, 'absence.endHasDecisions')).resolves.toEqual({ kind: 'DONE' });
    expect(asked()[1]!.url).toBe(`${BASE}?userId=u-1&includeEnded=true`);

    lost();
    fetchMock.mockResolvedValueOnce(answer(200, [absence()]));
    await expect(sendEnd(ME, absence(), at, 'absence.endHasDecisions')).resolves.toEqual({ kind: 'NOT_DONE' });

    lost();
    fetchMock.mockResolvedValueOnce(answer(200, [absence({ status: 'WITHDRAWN', phase: 'WITHDRAWN' })]));
    await expect(sendWithdraw(ME, 'a1', 'absence.withdrawHasDecisions')).resolves.toEqual({ kind: 'DONE' });

    lost();
    lost();
    await expect(sendWithdraw(ME, 'a1', 'absence.withdrawHasDecisions')).resolves.toEqual({ kind: 'UNKNOWN' });
  });
});
