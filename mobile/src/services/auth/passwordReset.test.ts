import { ANSWER_WITHIN_MS } from '../answerLimit';

/**
 * The reset request through the app's own Supabase client against a stubbed fetch: what leaves the phone, and what the
 * screen is told. The project's address is read when services/supabase.ts is loaded, so it is set first.
 */
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn() }));
jest.mock('react-native-url-polyfill/auto', () => ({}));

process.env['EXPO_PUBLIC_SUPABASE_URL'] = 'https://project.example.test';
process.env['EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY'] = 'sb_publishable_test';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { requestPasswordReset, webAddress } = require('./passwordReset') as typeof import('./passwordReset');

const fetchMock = jest.fn();
const answer = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  process.env['EXPO_PUBLIC_WEB_URL'] = 'https://app.example.test/';
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
  fetchMock.mockReset();
});

afterEach(() => jest.useRealTimers());

describe('the web’s address', () => {
  it.each([
    ['https://app.example.test', 'https://app.example.test'],
    ['https://app.example.test//', 'https://app.example.test'],
    ['http://app.example.test', null],
    ['wss://app.example.test', null],
    ['not an address', null],
    ['', null],
  ])('%j is %j', (raw, address) => {
    process.env['EXPO_PUBLIC_WEB_URL'] = raw;
    expect(webAddress()).toBe(address);
  });
});

describe('asking for a reset', () => {
  it('asks Auth for a link to the web’s page in the reader’s language, with no key of the app’s', async () => {
    fetchMock.mockResolvedValue(answer(200));
    await expect(requestPasswordReset('anna@example.com', 'en')).resolves.toBe('answered');
    const [url, init] = fetchMock.mock.calls[0]! as [string, { method: string; body: string; headers: Record<string, string> }];
    expect(url).toBe(
      `https://project.example.test/auth/v1/recover?redirect_to=${encodeURIComponent('https://app.example.test/en/update-password')}`,
    );
    expect(init.method).toBe('POST');
    // Without PKCE: the link has to work in the phone's browser, which holds no verifier of the app's.
    expect(JSON.parse(init.body)).toMatchObject({ email: 'anna@example.com', code_challenge: null });
    const headers = new Headers(init.headers);
    expect([headers.get('apikey'), headers.get('cache-control')]).toEqual(['sb_publishable_test', 'no-store']);
  });

  it.each([400, 404, 422, 429, 500, 503])('reads a %i like any other answer', async (status) => {
    fetchMock.mockResolvedValue(answer(status, { code: status, msg: 'no' }));
    await expect(requestPasswordReset('anna@example.com', 'sv')).resolves.toBe('answered');
  });

  // A proxy's own page is an answer too: reading it apart from the others would tell the addresses apart.
  it.each([404, 429])('reads a %i without JSON like any other answer', async (status) => {
    fetchMock.mockResolvedValue(new Response('<html>', { status }));
    await expect(requestPasswordReset('anna@example.com', 'sv')).resolves.toBe('answered');
  });

  it('says that no answer came where the request fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    await expect(requestPasswordReset('anna@example.com', 'sv')).resolves.toBe('noAnswer');
  });

  it('gives up after the time limit, and the request with it', async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise(() => undefined));
    const outcome = requestPasswordReset('anna@example.com', 'sv');
    await jest.advanceTimersByTimeAsync(ANSWER_WITHIN_MS - 1);
    const [, init] = fetchMock.mock.calls[0]! as [string, { signal: AbortSignal }];
    expect(init.signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await expect(outcome).resolves.toBe('noAnswer');
    expect(init.signal.aborted).toBe(true);
  });

  it('sends nothing from a build without the web’s address', async () => {
    delete process.env['EXPO_PUBLIC_WEB_URL'];
    await expect(requestPasswordReset('anna@example.com', 'sv')).resolves.toBe('noAnswer');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
