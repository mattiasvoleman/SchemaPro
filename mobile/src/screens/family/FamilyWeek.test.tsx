/**
 * What stays on screen when a week cannot be read: the week that was asked for, with the sentence over it, and never
 * another child's or another week's.
 */
import React from 'react';
import { RefreshControl, Text, TouchableOpacity } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import { ApiError } from '../../services/api';
import { fetchFamilySchedule, type FamilySchedule } from '../../services/familySchedule';
import { AppThemeProvider } from '../../theme/ThemeContext';
import { FamilyWeek } from './FamilyWeek';

jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../../context/LocaleContext', () => {
  // One object, built in the factory: a new t per render would read the week again without end.
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../services/familySchedule', () => ({
  ...jest.requireActual('../../services/familySchedule'),
  fetchFamilySchedule: jest.fn(),
}));

const t = translatorFor('sv');
const read = jest.mocked(fetchFamilySchedule);

/** A week of one lesson, named after whose it is and which week. */
const weekOf = (studentId: string, subject: string, from = '2026-10-19', isoWeek = '2026-W43'): FamilySchedule => ({
  student: { id: studentId, firstName: studentId },
  week: { from, to: from, isoWeek },
  today: from,
  bounds: { earliest: '2026-08-17', latest: null },
  timezone: 'Europe/Stockholm',
  lessons: [
    { id: `${studentId}-${from}`, date: from, start: '08:10', end: '08:50', subject, subjectColor: null, room: 'A1', teachers: [], status: 'SCHEDULED', substitute: false },
  ],
  lunches: [],
  rasts: [],
});

type Tree = TestRenderer.ReactTestRenderer;
const screen = (studentId: string) => (
  <AppThemeProvider>
    <FamilyWeek studentId={studentId} title="Schema" subtitle="Veckan" />
  </AppThemeProvider>
);
const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
const texts = (tree: Tree): string =>
  tree.root
    .findAllByType(Text)
    .map((node) => [node.props.children].flat().filter((child) => typeof child === 'string').join(''))
    .join('\n');
const pull = async (tree: Tree) => {
  await act(async () => {
    await tree.root.findByType(RefreshControl).props.onRefresh();
  });
};
const press = async (tree: Tree, label: string) => {
  const chip = tree.root
    .findAllByType(TouchableOpacity)
    .find((node) => node.findAllByType(Text).some((text) => text.props.children === label))!;
  await act(async () => {
    chip.props.onPress();
  });
  await settle();
};
const drawn = async (studentId = 'ella'): Promise<Tree> => {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(screen(studentId));
  });
  await settle();
  return tree;
};
const offline = () => Promise.reject(new TypeError('Network request failed'));

beforeEach(() => {
  read.mockReset();
  read.mockImplementation(async (id) => weekOf(id, 'Matematik'));
});

describe('a week that cannot be read again', () => {
  it.each([
    ['no connection', new TypeError('Network request failed')],
    ['a server that fails', new ApiError(503, 'x')],
    ['a session that could not be renewed', new ApiError(401, 'x', 'NOT_AUTHENTICATED')],
  ])('keeps the week on screen with the sentence over it, after %s', async (_case, failure) => {
    const tree = await drawn();
    read.mockRejectedValueOnce(failure);
    await pull(tree);
    expect(texts(tree)).toContain('Matematik');
    expect(texts(tree)).toContain(t('childSchedule.loadError'));
    // The next read that answers takes the sentence away.
    await pull(tree);
    expect(texts(tree)).not.toContain(t('childSchedule.loadError'));
    await act(async () => tree.unmount());
  });

  it.each([403, 404])('takes down a week the server refuses with %i', async (status) => {
    const tree = await drawn();
    read.mockRejectedValueOnce(new ApiError(status, 'x'));
    await pull(tree);
    expect(texts(tree)).not.toContain('Matematik');
    expect(texts(tree)).toContain(t('childSchedule.loadError'));
    await act(async () => tree.unmount());
  });

  it('shows nothing of one child under another whose week cannot be read, and nothing of the sentence while it is asked', async () => {
    const tree = await drawn('ella');
    read.mockImplementationOnce(offline);
    await pull(tree);
    let fail!: (reason: Error) => void;
    read.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    await act(async () => tree.update(screen('liam')));
    expect(texts(tree)).not.toContain('Matematik');
    expect(texts(tree)).not.toContain(t('childSchedule.loadError'));
    await act(async () => fail(new TypeError('Network request failed')));
    expect(texts(tree)).not.toContain('Matematik');
    expect(texts(tree)).toContain(t('childSchedule.loadError'));
    await act(async () => tree.unmount());
  });

  it('shows nothing of one week under another that cannot be read', async () => {
    const tree = await drawn();
    await press(tree, t('childSchedule.week'));
    expect(texts(tree)).toContain('Matematik');
    read.mockImplementationOnce(offline);
    await press(tree, '›');
    expect(texts(tree)).not.toContain('Matematik');
    expect(texts(tree)).toContain(t('childSchedule.loadError'));
    await act(async () => tree.unmount());
  });
});
