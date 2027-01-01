import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { apiRequest, ApiError } from './api';
import {
  CRISIS_CHANNEL_ID,
  disablePush,
  easProjectId,
  enablePush,
  ensureAndroidChannel,
  followPhonePermission,
  foregroundPresentation,
  forgetTap,
  isPushEnabledFor,
  refreshRegistration,
  releaseOnSignedOut,
  releasePending,
  serverPushEnabled,
  startSignedIn,
  takeLastTap,
  unregisterOnLogout,
} from './pushRegistration';

/**
 * Push registration on a device several people may share. Under test: push
 * is asked for only when the person turns it on and the school has it; the
 * consent is the signed-in person's own (teacher B never inherits A's
 * switch); logout always ends with this device off A's push — directly, or
 * through the release at the next start when the network was gone — and
 * never hangs on a dead network for more than the 4-second limit. The token
 * is asked for with the EAS project id the app config carries, a build
 * without one asks the phone nothing, and on Android the channel exists
 * before the phone is asked.
 */

const mockStore = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked-this-device',
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    if (!/^[\w.-]+$/.test(key)) throw new Error(`invalid SecureStore key ${key}`);
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));
let mockLastResponse: unknown = null;
jest.mock('expo-notifications', () => ({
  getLastNotificationResponse: jest.fn(() => mockLastResponse),
  clearLastNotificationResponse: jest.fn(() => {
    mockLastResponse = null;
  }),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
  unregisterForNotificationsAsync: jest.fn(async () => undefined),
  setNotificationChannelAsync: jest.fn(async () => null),
  AndroidImportance: { DEFAULT: 3, MAX: 7 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
}));
// The app config as the build carries it: app.json's extra.eas.projectId
// (written by eas init) and an EAS Update manifest's easConfig. Getters, so
// that each test sets what its build has.
let mockExpoConfig: unknown = null;
let mockEasConfig: unknown = null;
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return mockExpoConfig;
    },
    get easConfig() {
      return mockEasConfig;
    },
  },
}));
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('./api', () => ({ ...jest.requireActual('./api'), apiRequest: jest.fn() }));
jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

// apiRequest is mocked, so nothing here fetches. Defined outright so that
// jest's fake timers, which walk the globals, do not trip expo's lazy fetch
// getter (and its native-module require) after the suite is done.
Object.defineProperty(global, 'fetch', { value: jest.fn(), writable: true, configurable: true });

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const TOKEN = 'ExponentPushToken[abcdefghij]';

type Route = (path: string, options?: { method?: string; body?: unknown; signal?: AbortSignal }) => Promise<unknown>;
let route: Route;
const calls = () => (apiRequest as jest.Mock).mock.calls.map(([path, options]) => [path, options?.body ?? null]);

beforeEach(() => {
  mockStore.clear();
  mockExpoConfig = { extra: { eas: { projectId: 'eas-project' } } };
  mockEasConfig = null;
  route = async (path) => (path === '/api/v1/push/config' ? { enabled: true } : undefined);
  (apiRequest as jest.Mock).mockReset().mockImplementation((path: string, options?: never) => route(path, options));
  (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false, canAskAgain: true });
  (Notifications.requestPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
  (Notifications.getExpoPushTokenAsync as jest.Mock).mockResolvedValue({ type: 'expo', data: TOKEN });
  (Notifications.unregisterForNotificationsAsync as jest.Mock).mockClear();
});

describe('turning push on', () => {
  it('asks the school first, then the phone, then registers this device with the reader’s language', async () => {
    await expect(enablePush(A, 'sv')).resolves.toBe('ENABLED');
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: 'eas-project' });
    expect(calls()).toEqual([
      ['/api/v1/push/config', null],
      ['/api/v1/devices', { token: TOKEN, platform: 'ANDROID', locale: 'sv' }],
    ]);
    expect(await isPushEnabledFor(A)).toBe(true);
    expect(mockStore.get(`sp_push_enabled_${A}`)).toBe('1');
  });

  it('asks the phone nothing when the school has push off', async () => {
    route = async (path) => (path === '/api/v1/push/config' ? { enabled: false } : undefined);
    await expect(enablePush(A, 'sv')).resolves.toBe('SERVER_OFF');
    expect(Notifications.getPermissionsAsync).not.toHaveBeenCalled();
    expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
    expect(await isPushEnabledFor(A)).toBe(false);
  });

  it('says the gateway’s PUSH_DISABLED as the school having push off', async () => {
    route = async (path) => {
      if (path === '/api/v1/push/config') return { enabled: true };
      throw new ApiError(409, 'Push är avstängt.', 'PUSH_DISABLED');
    };
    await expect(enablePush(A, 'sv')).resolves.toBe('SERVER_OFF');
    expect(await isPushEnabledFor(A)).toBe(false);
  });

  it('stops at a refusal on the phone, and at a build without an EAS project', async () => {
    (Notifications.requestPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false, canAskAgain: false });
    await expect(enablePush(A, 'sv')).resolves.toBe('DENIED');
    mockExpoConfig = { extra: {} };
    await expect(enablePush(A, 'sv')).resolves.toBe('UNSUPPORTED');
    expect(calls().filter(([path]) => path === '/api/v1/devices')).toEqual([]);
  });

  it('answers false for the school’s switch when the gateway cannot be reached', async () => {
    route = async () => {
      throw new Error('network');
    };
    await expect(serverPushEnabled()).resolves.toBe(false);
  });
});

describe('the EAS project id comes from the app config', () => {
  it('reads app.json’s extra.eas.projectId first, and asks Expo for the token with it', async () => {
    mockExpoConfig = { extra: { eas: { projectId: 'from-app-json' } } };
    mockEasConfig = { projectId: 'from-update' };
    expect(easProjectId()).toBe('from-app-json');
    await expect(enablePush(A, 'sv')).resolves.toBe('ENABLED');
    expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: 'from-app-json' });
  });

  it('falls back to easConfig where the expo config has none', async () => {
    mockEasConfig = { projectId: 'from-update' };
    for (const config of [null, { extra: {} }, { extra: { eas: { projectId: '  ' } } }]) {
      mockExpoConfig = config;
      expect(easProjectId()).toBe('from-update');
    }
    await expect(enablePush(A, 'sv')).resolves.toBe('ENABLED');
    expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({ projectId: 'from-update' });
  });

  it('trims what it reads', () => {
    mockExpoConfig = { extra: { eas: { projectId: ' eas-project\n' } } };
    expect(easProjectId()).toBe('eas-project');
  });

  it.each([
    ['no config at all', null, null],
    ['no extra.eas and no easConfig', { extra: {} }, {}],
    ['a blank id', { extra: { eas: { projectId: ' ' } } }, { projectId: '' }],
    ['an id that is not a string', { extra: { eas: { projectId: 42 } } }, { projectId: null }],
  ])('treats %s as a build without a project: UNSUPPORTED, and the phone is asked nothing', async (_case, expoConfig, easConfig) => {
    mockExpoConfig = expoConfig;
    mockEasConfig = easConfig;
    expect(easProjectId()).toBeNull();
    await expect(enablePush(A, 'sv')).resolves.toBe('UNSUPPORTED');
    expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
    expect(Notifications.getPermissionsAsync).not.toHaveBeenCalled();
    expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(calls().filter(([path]) => path === '/api/v1/devices')).toEqual([]);
    expect(await isPushEnabledFor(A)).toBe(false);
  });

  it('refreshes nothing once a build has no project, even for a person who turned push on', async () => {
    await enablePush(A, 'sv');
    (apiRequest as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
    mockExpoConfig = null;
    await expect(refreshRegistration(A, 'sv')).resolves.toBe('UNSUPPORTED');
    expect(calls()).toEqual([['/api/v1/push/config', null]]);
  });
});

describe('consent is per person on a shared device', () => {
  it('never registers B on the strength of A’s switch', async () => {
    await enablePush(A, 'sv');
    (apiRequest as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
    await expect(refreshRegistration(B, 'sv')).resolves.toBe('OFF');
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('refreshes A’s own registration, with a new language, and never asks the phone again', async () => {
    await enablePush(A, 'sv');
    (apiRequest as jest.Mock).mockClear();
    (Notifications.requestPermissionsAsync as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
    await expect(refreshRegistration(A, 'en')).resolves.toBe('ENABLED');
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(calls()).toContainEqual(['/api/v1/devices', { token: TOKEN, platform: 'ANDROID', locale: 'en' }]);
  });

  it('does not refresh once the phone’s permission is gone', async () => {
    await enablePush(A, 'sv');
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false, canAskAgain: false });
    await expect(refreshRegistration(A, 'sv')).resolves.toBe('DENIED');
  });

  // Kommande's daily summary is mailed to those without a registered device: a phone that refuses must not count as one.
  it('drops the row while the phone refuses, keeps A’s switch, and registers again once it allows', async () => {
    await enablePush(A, 'sv');
    (apiRequest as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false, canAskAgain: false });
    await expect(startSignedIn(A)).resolves.toBe('DENIED');
    expect(calls()).toEqual([
      ['/api/v1/push/config', null],
      ['/api/v1/devices/unregister', { token: TOKEN }],
    ]);
    expect(mockStore.has('sp_push_token')).toBe(false);
    expect(mockStore.has('sp_push_release')).toBe(false);
    expect(await isPushEnabledFor(A)).toBe(true);
    // Nothing is left to unregister the next time.
    (apiRequest as jest.Mock).mockClear();
    await expect(startSignedIn(A)).resolves.toBe('DENIED');
    expect(calls()).toEqual([['/api/v1/push/config', null]]);

    (apiRequest as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
    await expect(startSignedIn(A)).resolves.toBe('ENABLED');
    expect(calls()).toContainEqual(['/api/v1/devices', { token: TOKEN, platform: 'ANDROID', locale: 'sv' }]);
    expect(mockStore.get('sp_push_token')).toBe(TOKEN);
  });

  it('goes on when the row cannot be dropped, and tries again the next time', async () => {
    await enablePush(A, 'sv');
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false, canAskAgain: false });
    route = async (path) => {
      if (path === '/api/v1/push/config') return { enabled: true };
      throw new Error('network');
    };
    await expect(refreshRegistration(A, 'sv')).resolves.toBe('DENIED');
    expect(mockStore.get('sp_push_token')).toBe(TOKEN);
    (apiRequest as jest.Mock).mockClear();
    route = async (path) => (path === '/api/v1/push/config' ? { enabled: true } : undefined);
    await expect(refreshRegistration(A, 'sv')).resolves.toBe('DENIED');
    expect(calls()).toContainEqual(['/api/v1/devices/unregister', { token: TOKEN }]);
    expect(mockStore.has('sp_push_token')).toBe(false);
  });

  it('follows the permission when the app comes back, and asks the gateway nothing while the two agree', async () => {
    await enablePush(A, 'sv');
    (apiRequest as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
    await followPhonePermission(A);
    expect(calls()).toEqual([]);

    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false, canAskAgain: false });
    await followPhonePermission(A);
    expect(calls()).toContainEqual(['/api/v1/devices/unregister', { token: TOKEN }]);
    (apiRequest as jest.Mock).mockClear();
    await followPhonePermission(A);
    expect(calls()).toEqual([]);

    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
    await followPhonePermission(A);
    expect(calls()).toContainEqual(['/api/v1/devices', { token: TOKEN, platform: 'ANDROID', locale: 'sv' }]);
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);

    // B never turned push on: nothing of the phone's permission is B's to act on.
    (apiRequest as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: false, canAskAgain: false });
    await followPhonePermission(B);
    expect(calls()).toEqual([]);
  });

  it('releases a registration that landed after a logout or a refusal had already unregistered A', async () => {
    // A start's refresh and the role recheck's refusal begin together: the
    // flag is read, the logout unregisters, and only then does the register
    // reach the gateway, under a bearer that still works.
    await enablePush(A, 'sv');
    (apiRequest as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
    let loggedOut = false;
    route = async (path) => {
      if (path === '/api/v1/push/config') return { enabled: true };
      if (path === '/api/v1/devices' && !loggedOut) {
        loggedOut = true;
        await unregisterOnLogout(A);
      }
      return undefined;
    };
    await expect(refreshRegistration(A, 'sv')).resolves.toBe('OFF');
    expect(calls()).toEqual([
      ['/api/v1/push/config', null],
      ['/api/v1/devices', { token: TOKEN, platform: 'ANDROID', locale: 'sv' }],
      ['/api/v1/devices/unregister', { token: TOKEN }],
    ]);
    // The row the register wrote goes at the next signed-in start; the phone stops now.
    expect(mockStore.get('sp_push_release')).toBe(TOKEN);
    expect(mockStore.has('sp_push_token')).toBe(false);
    expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
  });
});

describe('logout never leaves the device registered', () => {
  it('unregisters this device’s row and clears A’s switch', async () => {
    await enablePush(A, 'sv');
    (apiRequest as jest.Mock).mockClear();
    await unregisterOnLogout(A);
    expect(calls()).toEqual([['/api/v1/devices/unregister', { token: TOKEN }]]);
    expect((apiRequest as jest.Mock).mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(await isPushEnabledFor(A)).toBe(false);
    expect(mockStore.has('sp_push_release')).toBe(false);
  });

  it('gives up after four seconds and leaves the token for release at the next start', async () => {
    jest.useFakeTimers();
    try {
      await enablePush(A, 'sv');
      route = (path, options) =>
        path === '/api/v1/devices/unregister'
          ? new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(new Error('aborted'))))
          : Promise.resolve(undefined);
      const done = unregisterOnLogout(A);
      await jest.advanceTimersByTimeAsync(3_999);
      expect(mockStore.has('sp_push_release')).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await done;
      expect(mockStore.get('sp_push_release')).toBe(TOKEN);
      expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
      expect(await isPushEnabledFor(A)).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('bounds the whole call at four seconds, even when apiRequest never honours the signal (an expired bearer refreshing on a dead network)', async () => {
    jest.useFakeTimers();
    try {
      await enablePush(A, 'sv');
      route = (path) => (path === '/api/v1/devices/unregister' ? new Promise(() => undefined) : Promise.resolve(undefined));
      let done = false;
      void unregisterOnLogout(A).then(() => {
        done = true;
      });
      await jest.advanceTimersByTimeAsync(4_000);
      expect({ done, release: mockStore.get('sp_push_release') ?? null }).toEqual({ done: true, release: TOKEN });
      expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('forgets the token once the gateway has dropped the row', async () => {
    await enablePush(A, 'sv');
    await unregisterOnLogout(A);
    expect(mockStore.has('sp_push_token')).toBe(false);
  });

  it('releases the left-over token at the next signed-in start, whoever signs in', async () => {
    mockStore.set('sp_push_release', TOKEN);
    await releasePending();
    expect(calls()).toEqual([['/api/v1/devices/release', { token: TOKEN }]]);
    expect(mockStore.has('sp_push_release')).toBe(false);
  });

  it('keeps the token for another try when the release cannot reach the gateway', async () => {
    mockStore.set('sp_push_release', TOKEN);
    route = async () => {
      throw new Error('network');
    };
    await releasePending();
    expect(mockStore.get('sp_push_release')).toBe(TOKEN);
  });

  it('does nothing at logout for a person who never turned push on', async () => {
    mockStore.set('sp_push_token', TOKEN);
    await unregisterOnLogout(B);
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('drops the row when the person turns push off, and keeps it for release if that fails', async () => {
    await enablePush(A, 'sv');
    route = async () => {
      throw new Error('network');
    };
    await disablePush(A);
    expect(await isPushEnabledFor(A)).toBe(false);
    expect(mockStore.get('sp_push_release')).toBe(TOKEN);
    expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
  });
});

describe('a sign-out the app did not start never leaves the device registered either', () => {
  it('A’s session ended without the logout button: the phone stops at once, and B’s sign-in releases A’s row', async () => {
    await enablePush(A, 'sv');
    await releaseOnSignedOut();
    expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(mockStore.get('sp_push_release')).toBe(TOKEN);
    (apiRequest as jest.Mock).mockClear();
    await expect(startSignedIn(B)).resolves.toBe('OFF');
    expect(calls()).toEqual([['/api/v1/devices/release', { token: TOKEN }]]);
    expect(mockStore.has('sp_push_release')).toBe(false);
  });

  it('B signs in where A’s token was left with nothing marked: A’s row is released before B’s own (absent) choice', async () => {
    await enablePush(A, 'sv');
    (apiRequest as jest.Mock).mockClear();
    await expect(startSignedIn(B)).resolves.toBe('OFF');
    expect(calls()).toEqual([['/api/v1/devices/release', { token: TOKEN }]]);
    expect(mockStore.has('sp_push_token')).toBe(false);
  });

  it('A signing back in is registered again by A’s own standing choice', async () => {
    await enablePush(A, 'sv');
    await releaseOnSignedOut();
    (apiRequest as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
    await expect(startSignedIn(A)).resolves.toBe('ENABLED');
    expect(calls()).toEqual([
      ['/api/v1/devices/release', { token: TOKEN }],
      ['/api/v1/push/config', null],
      ['/api/v1/devices', { token: TOKEN, platform: 'ANDROID', locale: 'sv' }],
    ]);
  });

  it('a start that finds no session and no token does nothing', async () => {
    await releaseOnSignedOut();
    expect(Notifications.unregisterForNotificationsAsync).not.toHaveBeenCalled();
    expect(mockStore.size).toBe(0);
  });

  it('registers in the language stored on the device, not the screen’s Swedish default', async () => {
    await enablePush(A, 'sv');
    mockStore.set('sp_locale', 'en');
    (apiRequest as jest.Mock).mockClear();
    (Notifications.getPermissionsAsync as jest.Mock).mockResolvedValue({ granted: true, canAskAgain: true });
    await expect(startSignedIn(A)).resolves.toBe('ENABLED');
    expect(calls()).toContainEqual(['/api/v1/devices', { token: TOKEN, platform: 'ANDROID', locale: 'en' }]);
  });
});

describe('a notification tap', () => {
  it('that launched the app is acted on once, never replayed at a later sign-in', () => {
    mockLastResponse = { notification: { request: { identifier: 'n-1' } } };
    expect(takeLastTap()).toEqual({ type: null, notification: { request: { identifier: 'n-1' } } });
    expect(takeLastTap()).toBeNull();
  });

  it('that launched the app says which notice type its push carried, for the screen it opens', () => {
    mockLastResponse = {
      notification: { request: { identifier: 'n-3', content: { data: { notificationId: 'n-3', type: 'COVER_REQUESTED' } } } },
    };
    expect(takeLastTap()).toMatchObject({ type: 'COVER_REQUESTED', noticeId: 'n-3' });
    expect(takeLastTap()).toBeNull();
  });

  it('that launched the app carries the notification itself, which says when an alarm push arrived', () => {
    const notification = { date: 1_800_000_000, request: { identifier: 'n-4', content: { data: { type: 'CRISIS_ALARM' } } } };
    mockLastResponse = { notification };
    expect(takeLastTap()).toEqual({ type: 'CRISIS_ALARM', notification });
  });

  it('the running app acted on is forgotten', () => {
    mockLastResponse = { notification: { request: { identifier: 'n-2' } } };
    forgetTap();
    expect(takeLastTap()).toBeNull();
  });
});

describe('the Android channel', () => {
  it('is named in the reader’s language', async () => {
    await ensureAndroidChannel('sv');
    expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith('default', {
      name: 'Skolans notiser',
      importance: 3,
      lightColor: '#6366f1',
    });
    await ensureAndroidChannel('en');
    expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith('default', expect.objectContaining({ name: 'School notifications' }));
  });

  it('gives the alarm a channel of its own: the highest importance, through Do Not Disturb, with sound and a strong vibration, named in the reader’s language', async () => {
    await ensureAndroidChannel('sv');
    expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith('crisis', {
      name: 'Larm',
      description: 'Larm från skolan om utrymning och inrymning, med ljud och kraftig vibration.',
      importance: 7,
      bypassDnd: true,
      sound: 'default',
      enableVibrate: true,
      vibrationPattern: [0, 600, 250, 600, 250, 600],
      enableLights: true,
      lightColor: '#6366f1',
      lockscreenVisibility: 1,
      showBadge: true,
    });
    await ensureAndroidChannel('en');
    expect(Notifications.setNotificationChannelAsync).toHaveBeenCalledWith('crisis', expect.objectContaining({ name: 'Alarm' }));
    // The id is the one the gateway puts on the push.
    expect(CRISIS_CHANNEL_ID).toBe('crisis');
  });

  it('is made after the ordinary channel, and both even when the first cannot be made', async () => {
    (Notifications.setNotificationChannelAsync as jest.Mock).mockRejectedValueOnce(new Error('no channel service'));
    await expect(ensureAndroidChannel('sv')).resolves.toBeUndefined();
    expect((Notifications.setNotificationChannelAsync as jest.Mock).mock.calls.map(([id]) => id)).toEqual(['default', 'crisis']);
  });

  it('is not made in the guardian app, which is never sent an alarm', async () => {
    mockExpoConfig = { extra: { app: { id: 'vardnadshavare', name: 'Rastra vårdnadshavare', otherName: 'Rastra' } } };
    await ensureAndroidChannel('sv');
    expect((Notifications.setNotificationChannelAsync as jest.Mock).mock.calls.map(([id]) => id)).toEqual(['default']);
  });

  it('exists, like the ordinary one, before push is asked for', async () => {
    (Notifications.getPermissionsAsync as jest.Mock).mockImplementationOnce(async () => {
      expect((Notifications.setNotificationChannelAsync as jest.Mock).mock.calls.map(([id]) => id)).toEqual(['default', 'crisis']);
      return { granted: false, canAskAgain: true };
    });
    await expect(enablePush(A, 'sv')).resolves.toBe('ENABLED');
  });

  it('exists, in the reader’s language, before push is asked for and before the token is fetched', async () => {
    const steps: string[] = [];
    // Resolves a turn later, so a channel that was started but not awaited
    // would land after the permission calls.
    (Notifications.setNotificationChannelAsync as jest.Mock).mockImplementationOnce(
      async (_id: string, channel: { name: string }) => {
        await Promise.resolve();
        steps.push(`channel "${channel.name}"`);
        return null;
      },
    );
    (Notifications.getPermissionsAsync as jest.Mock).mockImplementationOnce(async () => {
      steps.push('permission read');
      return { granted: false, canAskAgain: true };
    });
    (Notifications.requestPermissionsAsync as jest.Mock).mockImplementationOnce(async () => {
      steps.push('permission asked');
      return { granted: true, canAskAgain: true };
    });
    (Notifications.getExpoPushTokenAsync as jest.Mock).mockImplementationOnce(async () => {
      steps.push('token');
      return { type: 'expo', data: TOKEN };
    });
    await expect(enablePush(A, 'en')).resolves.toBe('ENABLED');
    expect(steps).toEqual(['channel "School notifications"', 'permission read', 'permission asked', 'token']);
  });

  it('is not made on iPhone, where push is turned on as before', async () => {
    const os = Platform.OS;
    (Platform as { OS: string }).OS = 'ios';
    try {
      await expect(enablePush(A, 'sv')).resolves.toBe('ENABLED');
      expect(Notifications.setNotificationChannelAsync).not.toHaveBeenCalled();
      expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
      expect(calls()).toContainEqual(['/api/v1/devices', { token: TOKEN, platform: 'IOS', locale: 'sv' }]);
    } finally {
      (Platform as { OS: string }).OS = os;
    }
  });
});

describe('a push that arrives while the app is open', () => {
  const push = (type: string): unknown => ({ request: { content: { data: { type } } } });

  it('is a silent banner, kept in the list, for an ordinary notice', () => {
    expect(foregroundPresentation(push('LESSON_CANCELLED'))).toEqual({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false });
    expect(foregroundPresentation(null).shouldPlaySound).toBe(false);
    expect(foregroundPresentation({}).shouldPlaySound).toBe(false);
  });

  it('sounds for an alarm and for its end', () => {
    expect(foregroundPresentation(push('CRISIS_ALARM'))).toMatchObject({ shouldShowBanner: true, shouldPlaySound: true });
    expect(foregroundPresentation(push('CRISIS_ENDED')).shouldPlaySound).toBe(true);
  });
});

it('uses only keys SecureStore accepts (letters, digits, ".", "-", "_")', async () => {
  await enablePush(A, 'sv');
  route = async () => {
    throw new Error('network');
  };
  await unregisterOnLogout(A);
  const keys = (SecureStore.setItemAsync as jest.Mock).mock.calls.map(([key]) => key as string);
  expect(keys).toEqual(expect.arrayContaining([`sp_push_enabled_${A}`, 'sp_push_token', 'sp_push_release']));
  expect(keys.filter((key) => !/^[\w.-]+$/.test(key))).toEqual([]);
});
