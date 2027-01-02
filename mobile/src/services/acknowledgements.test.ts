import { getAccessToken, getSupabase } from './supabase';
import { ANSWER_WITHIN_MS } from './answerLimit';
import { ApiError } from './api';
import { noNetwork } from './network/deviceOffline';
import { translatorFor } from '../i18n';
import {
  answerAck,
  savedAs,
  confirmAck,
  fetchMyAcks,
  isStale,
  newestFirst,
  noteOf,
  waitingCount,
  type AckMine,
  type ConfirmOutcome,
} from './acknowledgements';

jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));
jest.mock('./network/deviceOffline', () => ({ noNetwork: jest.fn(), deviceOffline: jest.fn() }));

/**
 * Kvittens from the guardian's side, through the real gateway client against
 * a stubbed fetch: the request the gateway receives (URL, method, and that
 * nothing is sent but the bearer), the page the list comes in (the query
 * for what is asked, the cursor that is answered) and its order, and what each
 * refusal code becomes for the screen. A confirmation is never queued: with
 * the phone joined to no network no request is made at all. Supabase fails
 * the test if asked: the messages are the gateway's to answer.
 */

const REQUEST = '3e8a1c52-7d4b-4f09-b6a2-1c9e5d7f8a34';
const BASE = 'https://api.example.test/api/v1/acknowledgements';

const fetchMock = jest.fn();
const answer = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

const ack = (id: string, createdAt: string, over: Partial<AckMine> = {}): AckMine => ({
  id,
  title: 'Utflykten är på torsdag',
  body: 'Ta med matsäck.',
  rule: 'ANY',
  authorName: 'Anna Lind',
  createdAt,
  children: [{ id: 'c-1', name: 'Alva Elev', ofAge: false, staffNo: false }],
  ackedAt: null,
  consent: false,
  answer: null,
  answeredAt: null,
  closed: false,
  ...over,
});

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.example.test/';
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
  fetchMock.mockReset();
  (getAccessToken as jest.Mock).mockResolvedValue('jwt-guardian');
  (getSupabase as jest.Mock).mockImplementation(() => {
    throw new Error('The messages are the gateway’s to answer.');
  });
  jest.mocked(noNetwork).mockResolvedValue(false);
});

const HEADERS = { 'X-SchemaPro-Client': 'app', Authorization: 'Bearer jwt-guardian' };
const NEXT = '9b2f4c10-5a6d-4e83-8c17-0d3e6a9f1b52';

describe('fetchMyAcks', () => {
  it('asks the gateway for the guardian’s own messages, with nothing but the bearer, and no query when nothing is set', async () => {
    fetchMock.mockResolvedValue(answer(200, { items: [ack('a-1', '2026-11-02T08:00:00.000Z')], next: null }));
    const page = await fetchMyAcks();
    expect(fetchMock).toHaveBeenCalledWith(`${BASE}/mine`, { method: 'GET', headers: HEADERS });
    expect(page).toEqual({ items: [ack('a-1', '2026-11-02T08:00:00.000Z')], next: null });
    expect(getSupabase).not.toHaveBeenCalled();
  });

  it.each([
    ['only the message to continue after', { after: NEXT }, `?after=${NEXT}`],
    ['only how many', { limit: 25 }, '?limit=25'],
    ['both', { after: NEXT, limit: 100 }, `?after=${NEXT}&limit=100`],
    ['nothing, for an empty query', {}, ''],
  ])('puts %s in the query string', async (_name, query, suffix) => {
    fetchMock.mockResolvedValue(answer(200, { items: [], next: null }));
    await fetchMyAcks(query);
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/mine${suffix}`);
    expect(fetchMock.mock.calls[0][1]).toEqual({ method: 'GET', headers: HEADERS });
  });

  it('escapes a cursor that is not a plain uuid, so it cannot add a parameter of its own', async () => {
    fetchMock.mockResolvedValue(answer(200, { items: [], next: null }));
    await fetchMyAcks({ after: 'x&limit=100' });
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/mine?after=x%26limit%3D100`);
  });

  it('reads a child the gateway says nothing about as not of age, with no such no', async () => {
    const row = ack('a-1', '2026-11-02T08:00:00.000Z', { consent: true });
    const items = [{ ...row, children: [{ id: 'c-1', name: 'Alva Elev' }, { id: 'c-2', name: 'Bo Elev', ofAge: true, staffNo: true }] }];
    fetchMock.mockResolvedValue(answer(200, { items, next: null }));
    const page = await fetchMyAcks();
    expect(page.items[0]?.children).toEqual([
      { id: 'c-1', name: 'Alva Elev', ofAge: false, staffNo: false },
      { id: 'c-2', name: 'Bo Elev', ofAge: true, staffNo: true },
    ]);
  });

  it('hands back the cursor the gateway answers, for the older page', async () => {
    fetchMock.mockResolvedValue(answer(200, { items: [ack('a-1', '2026-11-02T08:00:00.000Z')], next: NEXT }));
    await expect(fetchMyAcks()).resolves.toMatchObject({ next: NEXT });
  });

  it('keeps a page with no messages that still has an older one behind it: only the cursor says there is no more', async () => {
    fetchMock.mockResolvedValue(answer(200, { items: [], next: NEXT }));
    await expect(fetchMyAcks()).resolves.toEqual({ items: [], next: NEXT });
  });

  it('puts the newest first within the page, whatever order the gateway answers in', async () => {
    fetchMock.mockResolvedValue(
      answer(200, {
        items: [
          ack('old', '2026-10-01T08:00:00.000Z'),
          ack('newest', '2026-11-04T08:00:00.000Z'),
          ack('middle', '2026-10-20T08:00:00.000Z'),
        ],
        next: null,
      }),
    );
    expect((await fetchMyAcks()).items.map((row) => row.id)).toEqual(['newest', 'middle', 'old']);
  });

  it('reads an answer from before the route paged, a bare array, as the one page it is', async () => {
    fetchMock.mockResolvedValue(answer(200, [ack('old', '2026-10-01T08:00:00.000Z'), ack('new', '2026-11-04T08:00:00.000Z')]));
    await expect(fetchMyAcks()).resolves.toEqual({
      items: [ack('new', '2026-11-04T08:00:00.000Z'), ack('old', '2026-10-01T08:00:00.000Z')],
      next: null,
    });
  });

  it('reads an empty answer, or one with no cursor or a cursor that is not an id, as no messages and no more', async () => {
    fetchMock.mockResolvedValue(answer(204));
    await expect(fetchMyAcks()).resolves.toEqual({ items: [], next: null });
    fetchMock.mockResolvedValue(answer(200, {}));
    await expect(fetchMyAcks()).resolves.toEqual({ items: [], next: null });
    fetchMock.mockResolvedValue(answer(200, { items: [], next: 7 }));
    await expect(fetchMyAcks()).resolves.toEqual({ items: [], next: null });
  });

  it('reads a gateway with no such route (a 404 without a code) as nothing to confirm, not as an error', async () => {
    fetchMock.mockResolvedValue(answer(404, { message: 'Cannot GET /api/v1/acknowledgements/mine' }));
    await expect(fetchMyAcks()).resolves.toEqual({ items: [], next: null });
    await expect(fetchMyAcks({ after: NEXT })).resolves.toEqual({ items: [], next: null });
  });

  it('throws a refusal that carries a code, and any other failure, as it came', async () => {
    fetchMock.mockResolvedValue(answer(404, { code: 'ACK_NOT_FOUND', message: 'Meddelandet finns inte.' }));
    await expect(fetchMyAcks()).rejects.toMatchObject({ name: 'ApiError', status: 404, code: 'ACK_NOT_FOUND' });
    fetchMock.mockResolvedValue(answer(500));
    const error = await fetchMyAcks().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 500 });
  });
});

describe('confirmAck', () => {
  it('posts to the message’s confirm route with no body, and hands back the time the gateway answered', async () => {
    fetchMock.mockResolvedValue(answer(200, { ackedAt: '2026-11-04T09:30:00.000Z' }));
    await expect(confirmAck(REQUEST)).resolves.toEqual({ kind: 'CONFIRMED', ackedAt: '2026-11-04T09:30:00.000Z' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${BASE}/${REQUEST}/confirm`);
    expect(init).toEqual({
      method: 'POST',
      headers: { 'X-SchemaPro-Client': 'app', Authorization: 'Bearer jwt-guardian' },
      // The time limit's.
      signal: expect.any(AbortSignal),
    });
    expect(getSupabase).not.toHaveBeenCalled();
  });

  it('reads an answer without a time as now, which the next read of the list corrects', async () => {
    jest.useFakeTimers({ now: new Date('2026-11-04T10:00:00.000Z'), doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'setTimeout', 'clearTimeout'] });
    try {
      fetchMock.mockResolvedValue(answer(200, {}));
      await expect(confirmAck(REQUEST)).resolves.toEqual({ kind: 'CONFIRMED', ackedAt: '2026-11-04T10:00:00.000Z' });
      fetchMock.mockResolvedValue(answer(204));
      await expect(confirmAck(REQUEST)).resolves.toEqual({ kind: 'CONFIRMED', ackedAt: '2026-11-04T10:00:00.000Z' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('escapes an id that is not a plain uuid, so it cannot reach another route', async () => {
    fetchMock.mockResolvedValue(answer(200, { ackedAt: '2026-11-04T09:30:00.000Z' }));
    await confirmAck('../settings');
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/..%2Fsettings/confirm`);
  });

  it.each([
    [409, 'ACK_CUSTODY_ENDED', 'ENDED'],
    [404, 'ACK_NOT_FOUND', 'GONE'],
    [403, 'ACK_NOT_A_GUARDIAN', 'NOT_GUARDIAN'],
  ] as const)('reads a %s with the code %s as %s', async (status, code, kind) => {
    fetchMock.mockResolvedValue(answer(status, { code, message: 'Svenska meningen.' }));
    await expect(confirmAck(REQUEST)).resolves.toEqual({ kind });
  });

  it.each([
    ['a 503 saying the database is busy, where nothing was done', answer(503, { code: 'DATABASE_BUSY' })],
    ['a 401', answer(401, { message: 'Unauthorized' })],
    ['a 409 with another code', answer(409, { code: 'SOMETHING_ELSE' })],
    ['a 404 with no code', answer(404, { message: 'Not Found' })],
  ])('reads %s as a failure', async (_name, response) => {
    fetchMock.mockResolvedValue(response);
    await expect(confirmAck(REQUEST)).resolves.toEqual({ kind: 'FAILED' });
  });

  it('says OFFLINE without asking when the phone is joined to no network, and keeps nothing', async () => {
    jest.mocked(noNetwork).mockResolvedValue(true);
    await expect(confirmAck(REQUEST)).resolves.toEqual({ kind: 'OFFLINE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  const cut = new Error('Aborted');
  cut.name = 'AbortError';
  it.each([
    ['a 500 with no code', () => Promise.resolve(answer(500))],
    ['a 502 from a server on the way', () => Promise.resolve(answer(502))],
    ['a request that did not get through', () => Promise.reject(new TypeError('Network request failed'))],
    ['a request that was cut off', () => Promise.reject(cut)],
    ['any other thrown error', () => Promise.reject(new Error('boom'))],
    ['an answer whose body broke off', () => Promise.resolve({ ok: true, status: 200, json: async () => ({}), text: async () => '{"ack' })],
  ])('says that %s left no answer: what was pressed may be saved', async (_name, response) => {
    fetchMock.mockImplementation(response);
    await expect(confirmAck(REQUEST)).resolves.toEqual({ kind: 'UNANSWERED' });
    await expect(answerAck(REQUEST, false, false)).resolves.toEqual({ kind: 'UNANSWERED' });
  });

  it('gives up on a request that hangs, so that the buttons are not held', async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockImplementation(() => new Promise(() => undefined));
      const sent = confirmAck(REQUEST);
      await jest.advanceTimersByTimeAsync(ANSWER_WITHIN_MS);
      await expect(sent).resolves.toEqual({ kind: 'UNANSWERED' });
      expect((fetchMock.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('tries when the phone only doubts its network: the gateway may well be reachable', async () => {
    // noNetwork is false for a network the phone has not validated (deviceOffline.ts).
    fetchMock.mockResolvedValue(answer(200, { ackedAt: '2026-11-04T09:30:00.000Z' }));
    await expect(confirmAck(REQUEST)).resolves.toMatchObject({ kind: 'CONFIRMED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('a question about a consent, in the list', () => {
  it('reads a row from before the consent fields as an ordinary message, confirmed or not', async () => {
    const row = (id: string, ackedAt: string | null) => ({
      id,
      title: 'Utflykten',
      body: 'Text',
      rule: 'ANY',
      authorName: 'Anna Lind',
      createdAt: '2026-11-01T08:00:00.000Z',
      children: [],
      ackedAt,
    });
    fetchMock.mockResolvedValue(answer(200, { items: [row('a', null), row('b', '2026-11-02T08:00:00.000Z')], next: null }));
    await expect(fetchMyAcks()).resolves.toEqual({
      items: [
        { ...row('a', null), consent: false, answer: null, answeredAt: null, closed: false },
        { ...row('b', '2026-11-02T08:00:00.000Z'), consent: false, answer: 'YES', answeredAt: '2026-11-02T08:00:00.000Z', closed: false },
      ],
      next: null,
    });
  });

  it('hands on what the gateway says of one', async () => {
    const row = ack('a', '2026-11-01T08:00:00.000Z', { consent: true, answer: 'NO', answeredAt: '2026-11-02T08:00:00.000Z', closed: true });
    fetchMock.mockResolvedValue(answer(200, { items: [row], next: null }));
    await expect(fetchMyAcks()).resolves.toEqual({ items: [row], next: null });
  });
});

describe('answerAck', () => {
  const JSON_HEADERS = { ...HEADERS, 'Content-Type': 'application/json' };

  it.each([
    [false, '{"consent":true}'],
    [true, '{"consent":true,"change":true}'],
  ])('says that a yes is one to a consent question, and with change %s that it takes back a no', async (change, body) => {
    fetchMock.mockResolvedValue(answer(200, { ackedAt: '2026-11-04T09:30:00.000Z' }));
    await expect(answerAck(REQUEST, true, change)).resolves.toEqual({ kind: 'CONFIRMED', ackedAt: '2026-11-04T09:30:00.000Z' });
    expect(fetchMock.mock.calls[0]).toEqual([`${BASE}/${REQUEST}/confirm`, { method: 'POST', headers: JSON_HEADERS, body, signal: expect.any(AbortSignal) }]);
  });

  it('posts a no to its own route with no body, and hands back the time the gateway answered', async () => {
    fetchMock.mockResolvedValue(answer(200, { declinedAt: '2026-11-04T09:31:00.000Z' }));
    await expect(answerAck(REQUEST, false, false)).resolves.toEqual({ kind: 'DECLINED', declinedAt: '2026-11-04T09:31:00.000Z' });
    expect(fetchMock.mock.calls[0]).toEqual([`${BASE}/${REQUEST}/decline`, { method: 'POST', headers: HEADERS, signal: expect.any(AbortSignal) }]);
  });

  it.each([
    [409, 'ACK_CONSENT_LIST_CLOSED', 'MOVED'],
    [409, 'ACK_ANSWER_CHANGE_NEEDED', 'MOVED'],
    [409, 'ACK_PUPIL_OF_AGE', 'OF_AGE'],
    [400, 'CONSENT_ANSWER_REQUIRED', 'ASKS_CONSENT'],
    [409, 'ACK_CUSTODY_ENDED', 'ENDED'],
    [422, 'ACK_NOT_A_CONSENT_ASK', 'FAILED'],
  ] as const)('reads a %s with the code %s as %s', async (status, code, kind) => {
    fetchMock.mockResolvedValue(answer(status, { code, message: 'Svenska meningen.' }));
    await expect(answerAck(REQUEST, true, false)).resolves.toEqual({ kind });
  });

  it('keeps nothing when the phone is joined to no network', async () => {
    jest.mocked(noNetwork).mockResolvedValue(true);
    await expect(answerAck(REQUEST, false, false)).resolves.toEqual({ kind: 'OFFLINE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('what a message says of a press that got no answer', () => {
  const at = '2026-11-04T09:30:00.000Z';
  const yes = ack('a', '2026-11-01T08:00:00.000Z', { answer: 'YES', ackedAt: at, answeredAt: at });
  const no = ack('a', '2026-11-01T08:00:00.000Z', { consent: true, answer: 'NO', answeredAt: at });
  const none = ack('a', '2026-11-01T08:00:00.000Z', { consent: true });

  it('is saved when it shows what was pressed', () => {
    expect(savedAs(yes, true)).toEqual({ kind: 'CONFIRMED', ackedAt: at });
    expect(savedAs(no, false)).toEqual({ kind: 'DECLINED', declinedAt: at });
  });

  it('is not saved when it shows the other answer, or none', () => {
    expect(savedAs(no, true)).toBeNull();
    expect(savedAs(yes, false)).toBeNull();
    expect(savedAs(none, true)).toBeNull();
    expect(savedAs(none, false)).toBeNull();
  });
});

describe('the list', () => {
  it('sorts newest first and breaks a tie by id, without touching the array it was given', () => {
    const rows = [ack('b', '2026-11-01T08:00:00.000Z'), ack('a', '2026-11-01T08:00:00.000Z'), ack('c', '2026-11-03T08:00:00.000Z')];
    expect(newestFirst(rows).map((row) => row.id)).toEqual(['c', 'a', 'b']);
    expect(rows.map((row) => row.id)).toEqual(['b', 'a', 'c']);
  });

  it('counts the messages that still wait for the guardian', () => {
    expect(waitingCount([])).toBe(0);
    expect(
      waitingCount([ack('a', '2026-11-01T08:00:00.000Z'), ack('b', '2026-11-02T08:00:00.000Z', { ackedAt: '2026-11-02T09:00:00.000Z' })]),
    ).toBe(1);
  });

  it('counts no consent question whose children are all of age, and every other message about them', () => {
    const grown = [{ id: 'c-1', name: 'Alva Elev', ofAge: true, staffNo: false }];
    const young = { id: 'c-2', name: 'Bo Elev', ofAge: false, staffNo: false };
    expect(waitingCount([ack('a', '2026-11-01T08:00:00.000Z', { consent: true, children: grown })])).toBe(0);
    expect(waitingCount([ack('a', '2026-11-01T08:00:00.000Z', { consent: true, children: [...grown, young] })])).toBe(1);
    expect(waitingCount([ack('a', '2026-11-01T08:00:00.000Z', { children: grown })])).toBe(1);
  });

  it('counts neither a question answered no nor an ended one', () => {
    expect(
      waitingCount([
        ack('a', '2026-11-01T08:00:00.000Z', { consent: true }),
        ack('b', '2026-11-02T08:00:00.000Z', { consent: true, answer: 'NO', answeredAt: '2026-11-02T09:00:00.000Z' }),
        ack('c', '2026-11-03T08:00:00.000Z', { consent: true, closed: true }),
      ]),
    ).toBe(1);
  });
});

describe('what the screen says of an outcome', () => {
  const sv = translatorFor('sv');
  const en = translatorFor('en');

  it.each([
    [{ kind: 'OFFLINE' }, 'warning', 'Bekräftelsen skickades inte. Kontrollera nätet och försök igen.', 'Your confirmation was not sent. Check your connection and try again.'],
    [
      { kind: 'LOST' },
      'warning',
      'Vi vet inte om bekräftelsen kom fram. Kortet visar det som är sparat nu. Försök igen om det inte stämmer.',
      'We do not know if your confirmation arrived. The card shows what is saved now. Try again if that is not right.',
    ],
    [
      { kind: 'LOST_UNREAD' },
      'warning',
      'Vi vet inte om bekräftelsen kom fram. Öppna sidan igen när nätet fungerar.',
      'We do not know if your confirmation arrived. Open the page again when the network works.',
    ],
    [{ kind: 'FAILED' }, 'danger', 'Det gick inte att bekräfta. Försök igen.', 'Could not confirm. Try again.'],
    [{ kind: 'ENDED' }, 'neutral', 'Meddelandet gäller inte längre dig, så du behöver inte bekräfta det.', 'The message no longer concerns you, so you do not need to confirm it.'],
    [{ kind: 'GONE' }, 'neutral', 'Meddelandet finns inte längre.', 'The message no longer exists.'],
    [{ kind: 'NOT_GUARDIAN' }, 'danger', 'Bara en vårdnadshavare kan bekräfta.', 'Only a guardian can confirm.'],
  ] as Array<[ConfirmOutcome, string, string, string]>)('words %j in both languages', (outcome, tone, svText, enText) => {
    expect(noteOf(outcome, sv)).toEqual({ tone, text: svText });
    expect(noteOf(outcome, en)).toEqual({ tone, text: enText });
  });

  it.each([
    [{ kind: 'OFFLINE' }, 'warning', 'Svaret skickades inte. Kontrollera nätet och försök igen.', 'Your answer was not sent. Check your network and try again.'],
    [
      { kind: 'LOST' },
      'warning',
      'Vi vet inte om svaret kom fram. Kortet visar det som är sparat nu. Försök igen om det inte stämmer.',
      'We do not know if your answer arrived. The card shows what is saved now. Try again if that is not right.',
    ],
    [
      { kind: 'LOST_UNREAD' },
      'warning',
      'Vi vet inte om svaret kom fram. Öppna sidan igen när nätet fungerar.',
      'We do not know if your answer arrived. Open the page again when the network works.',
    ],
    [{ kind: 'FAILED' }, 'danger', 'Svaret sparades inte. Försök igen.', 'Your answer was not saved. Try again.'],
    [{ kind: 'ENDED' }, 'neutral', 'Meddelandet gäller inte längre dig, så du behöver inte svara.', 'The message no longer applies to you, so you do not need to answer it.'],
    [{ kind: 'GONE' }, 'neutral', 'Meddelandet finns inte längre.', 'The message no longer exists.'],
    [{ kind: 'NOT_GUARDIAN' }, 'danger', 'Bara en vårdnadshavare kan svara.', 'Only a guardian can answer.'],
    [{ kind: 'MOVED' }, 'warning', 'Frågan har avslutats eller fått ett annat svar. Det du tryckte på sparades inte.', 'The question has been closed or got another answer. What you pressed was not saved.'],
    [{ kind: 'OF_AGE' }, 'warning', 'Det du tryckte på sparades inte. Myndiga elever svarar själva.', 'What you pressed was not saved. Pupils of age answer for themselves.'],
    [
      { kind: 'ASKS_CONSENT' },
      'warning',
      'Det här är en fråga om samtycke. Svara Jag samtycker eller Jag samtycker inte.',
      'This is a question about your consent. Answer I consent or I do not consent.',
    ],
  ] as Array<[ConfirmOutcome, string, string, string]>)('words %j after a yes or a no in both languages', (outcome, tone, svText, enText) => {
    expect(noteOf(outcome, sv, true)).toEqual({ tone, text: svText });
    expect(noteOf(outcome, en, true)).toEqual({ tone, text: enText });
  });

  it('has no sentence for an answer taken: the card itself turns into one', () => {
    expect(noteOf({ kind: 'CONFIRMED', ackedAt: '2026-11-04T09:30:00.000Z' }, sv)).toBeNull();
    expect(noteOf({ kind: 'DECLINED', declinedAt: '2026-11-04T09:30:00.000Z' }, sv, true)).toBeNull();
  });

  it('calls only a refusal about the message itself stale, which is when the list is read again', () => {
    expect(isStale({ kind: 'ENDED' })).toBe(true);
    expect(isStale({ kind: 'GONE' })).toBe(true);
    expect(isStale({ kind: 'MOVED' })).toBe(true);
    expect(isStale({ kind: 'OF_AGE' })).toBe(true);
    expect(isStale({ kind: 'ASKS_CONSENT' })).toBe(true);
    for (const kind of ['OFFLINE', 'LOST', 'LOST_UNREAD', 'FAILED', 'NOT_GUARDIAN'] as const) expect(isStale({ kind })).toBe(false);
    expect(isStale({ kind: 'DECLINED', declinedAt: '2026-11-04T09:30:00.000Z' })).toBe(false);
    expect(isStale({ kind: 'CONFIRMED', ackedAt: '2026-11-04T09:30:00.000Z' })).toBe(false);
  });
});
