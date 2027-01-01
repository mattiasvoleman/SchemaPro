import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { ExpoRoot, router } from 'expo-router';
import { inMemoryContext } from 'expo-router/build/testing-library/context-stubs';

/** There and back with the real router: Android's back button walks the history this leaves. */

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));
jest.mock('expo-linking', () => ({
  ...jest.requireActual('expo-linking'),
  createURL: (path: string) => `rastra://${path}`,
  resolveScheme: () => 'rastra',
  addEventListener: () => ({ remove() {} }),
  getInitialURL: async () => null,
}));
jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../context/NetworkContext', () => ({ useNetwork: () => ({ networkState: { isConnected: true } }) }));
jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ login: jest.fn(), loginWithSchoolAccount: jest.fn(), isLoading: false, error: null }),
}));
jest.mock('../../services/auth/passwordReset', () => ({ webAddress: () => 'https://app.example.test', requestPasswordReset: jest.fn() }));

import Login from '../../../app/(auth)/login';
import Forgot from '../../../app/(auth)/forgot-password';
import { translatorFor } from '../../i18n';

const sv = translatorFor('sv');

it('leaves no way back to Glömt lösenordet? once its own back link is used', async () => {
  process.env['EXPO_ROUTER_IMPORT_MODE'] = 'sync';
  jest.useFakeTimers();
  const context = inMemoryContext({ '(auth)/login': Login, '(auth)/forgot-password': Forgot });
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<ExpoRoot context={context} location="/login" />);
  });
  const press = async (label: string) => {
    const node = tree.root
      .findAll((n) => typeof n.props.onPress === 'function')
      .find((n) => n.findAll((m) => (m.type as unknown) === 'Text' && m.props.children === label).length > 0)!;
    await act(async () => {
      node.props.onPress();
      await jest.advanceTimersByTimeAsync(50);
    });
  };
  await act(async () => {
    await jest.advanceTimersByTimeAsync(50);
  });

  await press(sv('login.forgotPassword'));
  expect(router.canGoBack()).toBe(true);
  await press(`‹ ${sv('reset.back')}`);
  expect(router.canGoBack()).toBe(false);

  await act(async () => tree.unmount());
  jest.useRealTimers();
});
