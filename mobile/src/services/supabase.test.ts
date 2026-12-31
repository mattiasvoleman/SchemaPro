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
  // The client getSupabase() makes, all the way to the global fetch.
  const real = jest.requireActual<typeof import('@supabase/supabase-js')>('@supabase/supabase-js');
  const fetchSpy = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
  let client!: ReturnType<typeof import('./supabase')['getSupabase']>;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { createClient } = require('@supabase/supabase-js') as { createClient: jest.Mock };
    createClient.mockImplementationOnce(real.createClient);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    client = (require('./supabase') as typeof import('./supabase')).getSupabase();
  });
  await client.from('Notifications').select('id');
  await client.auth.signInWithPassword({ email: 'a@b.test', password: 'p' });
  await client.auth.stopAutoRefresh();
  const sent = fetchSpy.mock.calls.map(([, init]) => new Headers(init?.headers));
  const key = 'sb_publishable_test';
  expect(sent.map((headers) => [headers.get('cache-control'), headers.get('apikey')])).toEqual([['no-store', key], ['no-store', key]]);
  fetchSpy.mockRestore();
});
