import React from 'react';
import { AccessibilityInfo, Platform, TextInput } from 'react-native';
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

/** Glömt lösenordet?, drawn: what is asked for, how often, and what is said. The request is the service's. */

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));

const mockNavigate = jest.fn();
let mockParams: { email?: string } = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: mockNavigate }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
let mockConnected = true;
jest.mock('../../context/NetworkContext', () => ({ useNetwork: () => ({ networkState: { isConnected: mockConnected } }) }));
jest.mock('../../services/auth/passwordReset', () => ({ requestPasswordReset: jest.fn() }));

import { ForgotPasswordScreen } from './ForgotPasswordScreen';
import { requestPasswordReset } from '../../services/auth/passwordReset';
import { translatorFor } from '../../i18n';

const sv = translatorFor('sv');

let tree: TestRenderer.ReactTestRenderer;

const isHost = (node: ReactTestInstance, name: string): boolean => (node.type as unknown) === name;
const textOf = (node: ReactTestInstance): string => [node.props.children].flat(Infinity).join('');
const texts = (): string[] => tree.root.findAll((n) => isHost(n, 'Text')).map(textOf);
const field = () => tree.root.findByType(TextInput);
const button = (): ReactTestInstance =>
  tree.root.findAll((n) => n.props.accessibilityLabel === sv('reset.send') && typeof n.props.onPress === 'function')[0]!;

async function render(): Promise<void> {
  await act(async () => {
    tree = TestRenderer.create(<ForgotPasswordScreen />);
  });
}
const type = async (value: string) => act(async () => field().props.onChangeText(value));
const press = async () => act(async () => button().props.onPress());

beforeEach(() => {
  mockParams = {};
  mockConnected = true;
  jest.mocked(requestPasswordReset).mockReset().mockResolvedValue('answered');
});
afterEach(async () => {
  await act(async () => tree.unmount());
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('stands with the address typed on the sign-in screen, and asks for that one', async () => {
  mockParams = { email: 'anna@example.com' };
  await render();
  expect(field().props.value).toBe('anna@example.com');
  await press();
  expect(requestPasswordReset).toHaveBeenCalledWith('anna@example.com', 'sv');
  expect(texts()).toContain(sv('reset.sent'));
});

it('asks for nothing until the field holds an address', async () => {
  await render();
  expect(button().props.disabled).toBe(true);
  await type('anna');
  expect(button().props.disabled).toBe(true);
  await act(async () => field().props.onSubmitEditing());
  expect(requestPasswordReset).not.toHaveBeenCalled();
  await type('  anna@example.com ');
  await press();
  expect(requestPasswordReset).toHaveBeenCalledWith('anna@example.com', 'sv');
});

it('sends once however many taps, and not again for the same address', async () => {
  let answer!: () => void;
  jest.mocked(requestPasswordReset).mockReturnValue(new Promise((resolve) => (answer = () => resolve('answered'))));
  await render();
  await type('anna@example.com');
  const send = button();
  await act(async () => {
    send.props.onPress();
    send.props.onPress();
  });
  expect(requestPasswordReset).toHaveBeenCalledTimes(1);
  expect(field().props.editable).toBe(false);
  await act(async () => answer());
  expect(button().props.disabled).toBe(true);
  await act(async () => field().props.onSubmitEditing());
  expect(requestPasswordReset).toHaveBeenCalledTimes(1);
  await type('other@example.com');
  expect(button().props.disabled).toBe(false);
});

it('can send to the same address again after a minute', async () => {
  jest.useFakeTimers();
  await render();
  await type('anna@example.com');
  await press();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(59_999);
  });
  expect(button().props.disabled).toBe(true);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
  expect(button().props.disabled).toBe(false);
  await press();
  expect(requestPasswordReset).toHaveBeenCalledTimes(2);
  expect(button().props.disabled).toBe(true);
});

it('sends nothing without a network, and can be tried again when it is back', async () => {
  mockConnected = false;
  await render();
  await type('anna@example.com');
  await press();
  expect(requestPasswordReset).not.toHaveBeenCalled();
  expect(texts()).toContain(sv('reset.offline'));
  expect(button().props.disabled).toBe(false);
});

it('says that no answer came, keeps the button, and tells iOS', async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  const told = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  jest.mocked(requestPasswordReset).mockResolvedValue('noAnswer');
  await render();
  await type('anna@example.com');
  await press();
  expect(texts()).toContain(sv('reset.noAnswer'));
  expect(told).toHaveBeenCalledWith(sv('reset.noAnswer'));
  expect(button().props.disabled).toBe(false);
});

it('goes back to the sign-in screen', async () => {
  await render();
  const back = tree.root
    .findAll((n) => typeof n.props.onPress === 'function')
    .find((n) => n.findAll((m) => isHost(m, 'Text') && textOf(m) === `‹ ${sv('reset.back')}`).length > 0)!;
  await act(async () => back.props.onPress());
  expect(mockNavigate).toHaveBeenCalledWith('/(auth)/login');
});
