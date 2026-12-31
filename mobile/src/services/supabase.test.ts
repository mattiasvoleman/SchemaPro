import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { deviceOffline } from './network/deviceOffline';

/**
 * Ending a session on this device must leave nothing for the next start to
 * restore, offline too: supabase-js returns before removing the stored
 * session when it cannot refresh an expired one (GoTrueClient _signOut), and
 * a device that says it is offline is not kept waiting for it at all.
 */
const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-this-device',
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => void mockStore.set(key, value)),
  deleteItemAsync: jest.fn(async (key: string) => void mockStore.delete(key)),
}));
jest.mock('react-native-url-polyfill/auto', () => ({}));
jest.mock('./network/deviceOffline', () => ({ deviceOffline: jest.fn(async () => false) }));
const mockSignOut = jest.fn();
jest.mock('@supabase/supabase-js', () => ({
  ...jest.requireActual('@supabase/supabase-js'),
  createClient: jest.fn(() => ({ auth: { signOut: mockSignOut } })),
}));

process.env['EXPO_PUBLIC_SUPABASE_URL'] = 'https://projref.supabase.co';
process.env['EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY'] = 'sb_publishable_test';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { endSessionHere, storedSessionUserId } = require('./supabase') as typeof import('./supabase');

const KEY = 'sb-projref-auth-token';
beforeEach(() => {
  mockStore.clear();
  for (const [k, v] of [[KEY, '2'], [`${KEY}__chunk_0`, '{"access'], [`${KEY}__chunk_1`, '_token":"x"}'], [`${KEY}-code-verifier`, '1'], [`${KEY}-code-verifier__chunk_0`, 'v'], ['sp_sqlcipher_key', 'k'], ['sp_locale', 'en']] as const) mockStore.set(k, v);
});

it('removes the stored session itself when supabase-js could not reach Auth', async () => {
  mockSignOut.mockResolvedValue({ error: new AuthRetryableFetchError('Network request failed', 0) });
  await endSessionHere('local');
  expect(mockSignOut).toHaveBeenCalledWith({ scope: 'local' });
  expect([...mockStore.keys()].sort()).toEqual(['sp_locale', 'sp_sqlcipher_key']);
});

it('removes the stored session at once when the device says it is offline, and asks supabase-js nothing', async () => {
  // signOut would sit in its refresh retries for up to about 25 s first.
  (deviceOffline as jest.Mock).mockResolvedValueOnce(true);
  await endSessionHere('global');
  expect(mockSignOut).not.toHaveBeenCalled();
  expect([...mockStore.keys()].sort()).toEqual(['sp_locale', 'sp_sqlcipher_key']);
});

it('leaves the removal to supabase-js when it signed out', async () => {
  mockSignOut.mockResolvedValue({ error: null });
  await endSessionHere('global');
  expect(mockSignOut).toHaveBeenCalledWith({ scope: 'global' });
  expect(mockStore.has(KEY)).toBe(true);
});

it('reads the stored session’s user without the network, and nothing from a broken value', async () => {
  const json = JSON.stringify({ access_token: 'a', refresh_token: 'r', user: { id: 'auth-1' } });
  mockStore.set(KEY, '1');
  mockStore.set(`${KEY}__chunk_0`, json);
  await expect(storedSessionUserId()).resolves.toBe('auth-1');
  mockStore.set(`${KEY}__chunk_0`, '{not json');
  await expect(storedSessionUserId()).resolves.toBeNull();
  mockStore.clear();
  await expect(storedSessionUserId()).resolves.toBeNull();
});

it('asks that no answer be kept in the phone’s HTTP cache, with every request it sends', async () => {
  // The real client's request: the header must reach the fetch, beside the key.
  const sent: Headers[] = [];
  const real = jest.requireActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js');
  let made: unknown[] = [];
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createClient } = require('@supabase/supabase-js') as { createClient: jest.Mock };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('./supabase') as typeof import('./supabase')).getSupabase();
    made = createClient.mock.calls[0]!;
  });
  const [url, key, options] = made as [string, string, { global: { headers: Record<string, string> } }];
  const client = real.createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      ...options.global,
      fetch: async (_input, init) => {
        sent.push(new Headers(init?.headers));
        return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
      },
    },
  });
  await client.from('Notifications').select('id');
  expect(sent.map((headers) => [headers.get('cache-control'), headers.get('apikey')])).toEqual([['no-store', key]]);
});
