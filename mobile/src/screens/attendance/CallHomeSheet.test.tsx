import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Linking, Text } from 'react-native';

/** The sheet of one pupil's numbers: asked for when it is opened, dialled by a tap. */

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));
jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../services/callHome', () => ({ fetchCallHome: jest.fn() }));
jest.mock('../../services/network/deviceOffline', () => ({ noNetwork: jest.fn(async () => false) }));

import { CallHomeSheet } from './CallHomeSheet';
import { ApiError } from '../../services/api';
import { fetchCallHome } from '../../services/callHome';
import { noNetwork } from '../../services/network/deviceOffline';
import { translatorFor } from '../../i18n';

const sv = translatorFor('sv');
const fetched = jest.mocked(fetchCallHome);
const PUPIL = { id: 's1', name: 'Ada Andersson' };

let tree: TestRenderer.ReactTestRenderer | null = null;

async function open(): Promise<void> {
  await act(async () => {
    tree = TestRenderer.create(<CallHomeSheet pupil={PUPIL} onClose={jest.fn()} />);
  });
}

const words = (): string[] => tree!.root.findAllByType(Text).map((text) => [text.props.children].flat(Infinity).join(''));

beforeEach(() => {
  fetched.mockReset();
  jest.mocked(noNetwork).mockResolvedValue(false);
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
});

it('lists the guardians with their numbers and dials the one pressed', async () => {
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  fetched.mockResolvedValue({ ofAge: false, pupilPhone: null, guardians: [{ id: 'g1', firstName: 'Gun', lastName: 'Nord', phone: '070-000 00 00' }] });
  await open();
  expect(fetched).toHaveBeenCalledWith('s1', expect.anything());
  expect(words()).toEqual(expect.arrayContaining([sv('callHome.actionFor', { name: PUPIL.name }), sv('callHome.note'), 'Gun Nord', '070-000 00 00']));
  const link = tree!.root.findAll((n) => n.props.accessibilityLabel === 'Gun Nord 070-000 00 00' && typeof n.props.onPress === 'function')[0]!;
  await act(async () => link.props.onPress());
  expect(openURL).toHaveBeenCalledWith('tel:0700000000');
  openURL.mockRestore();
});

it('says a pupil is of age and offers their own number', async () => {
  fetched.mockResolvedValue({ ofAge: true, pupilPhone: '070-200 00 00', guardians: [] });
  await open();
  expect(words()).toEqual(expect.arrayContaining([sv('callHome.ofAge'), sv('callHome.pupil', { name: PUPIL.name }), '070-200 00 00']));
  expect(words()).not.toContain(sv('callHome.none'));
});

it('says a pupil of age has no number where there is none', async () => {
  fetched.mockResolvedValue({ ofAge: true, pupilPhone: null, guardians: [] });
  await open();
  expect(words()).toContain(sv('callHome.pupilMissing'));
});

it('says there is no number to show where no guardian is answered', async () => {
  fetched.mockResolvedValue({ ofAge: false, pupilPhone: null, guardians: [] });
  await open();
  expect(words()).toContain(sv('callHome.none'));
});

it.each([
  ['a refusal', new ApiError(403, 'nej', 'CALL_HOME_NOT_YOURS'), false, 'callHome.notYours' as const],
  ['another answer of the gateway', new ApiError(500, 'fel'), false, 'callHome.failed' as const],
  ['no network', new TypeError('Network request failed'), true, 'callHome.offline' as const],
  ['a request that failed on a network', new TypeError('Network request failed'), false, 'callHome.failed' as const],
])('says what came of %s', async (_what, error, offline, key) => {
  fetched.mockRejectedValue(error);
  jest.mocked(noNetwork).mockResolvedValue(offline);
  await open();
  expect(words()).toContain(sv(key));
});
