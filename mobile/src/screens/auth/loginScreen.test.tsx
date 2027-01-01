import React from 'react';
import { AccessibilityInfo, Platform, TextInput } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

/** The sign-in screen's two parts of "Glömt lösenordet?": the way there, and a failed sign-in said aloud on iOS. */

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
let mockError: string | null = null;
jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ login: jest.fn(), loginWithSchoolAccount: jest.fn(), isLoading: false, error: mockError }),
}));
let mockWeb: string | null = 'https://app.example.test';
jest.mock('../../services/auth/passwordReset', () => ({ webAddress: () => mockWeb }));

import LoginScreen from '../../../app/(auth)/login';
import { translatorFor } from '../../i18n';

const sv = translatorFor('sv');

async function render(): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<LoginScreen />);
  });
  return tree;
}

const forgot = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root
    .findAll((n) => typeof n.props.onPress === 'function')
    .find((n) => n.findAll((m) => (m.type as unknown) === 'Text' && m.props.children === sv('login.forgotPassword')).length > 0);

beforeEach(() => {
  mockError = null;
  mockWeb = 'https://app.example.test';
  mockPush.mockReset();
});
afterEach(() => jest.restoreAllMocks());

it('takes the typed address along to Glömt lösenordet?', async () => {
  const tree = await render();
  await act(async () => tree.root.findAllByType(TextInput)[0]!.props.onChangeText(' anna@example.com '));
  await act(async () => forgot(tree)!.props.onPress());
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/(auth)/forgot-password', params: { email: 'anna@example.com' } });
  await act(async () => tree.unmount());
});

it('says what its two fields hold, so that autofill need not guess', async () => {
  const tree = await render();
  expect(tree.root.findAllByType(TextInput).map((field) => field.props.autoComplete)).toEqual(['email', 'current-password']);
  await act(async () => tree.unmount());
});

it('has no such link in a build without the web’s address', async () => {
  mockWeb = null;
  const tree = await render();
  expect(forgot(tree)).toBeUndefined();
  await act(async () => tree.unmount());
});

it('tells iOS why the sign-in failed, each time it does', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const told = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  const tree = await render();
  expect(told).not.toHaveBeenCalled();
  for (const error of ['INVALID_CREDENTIALS', null, 'INVALID_CREDENTIALS']) {
    mockError = error;
    await act(async () => tree.update(<LoginScreen />));
  }
  expect(told.mock.calls).toEqual([[sv('authErrors.INVALID_CREDENTIALS')], [sv('authErrors.INVALID_CREDENTIALS')]]);
  await act(async () => tree.unmount());
});
