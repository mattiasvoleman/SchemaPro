/**
 * What stays on screen when a week cannot be read: the week that was asked for, with the sentence over it, and never
 * another child's or another week's.
 */
import React from 'react';
import { ActivityIndicator, RefreshControl, Text, TouchableOpacity } from 'react-native';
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
const screen = (studentId: string, reload?: () => Promise<void>) => (
  <AppThemeProvider>
    <FamilyWeek studentId={studentId} title="Schema" subtitle="Veckan" reload={reload} />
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
const drawn = async (studentId = 'ella', reload?: () => Promise<void>): Promise<Tree> => {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(screen(studentId, reload));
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

describe('a pull still out when the reader moves on', () => {
  /** A reload that answers when told to, and a pull begun against it. */
  const held = () => {
    let answer!: () => void;
    const reload = () => new Promise<void>((resolve) => (answer = resolve));
    const begin = async (tree: Tree) => {
      let pulled!: Promise<void>;
      await act(async () => {
        pulled = tree.root.findByType(RefreshControl).props.onRefresh();
      });
      return async () => {
        await act(async () => {
          answer();
          await pulled;
        });
        await settle();
      };
    };
    return { reload, begin };
  };

  it('leaves the other child’s week there, and stops spinning', async () => {
    read.mockImplementation(async (id) => weekOf(id, id === 'ella' ? 'Matematik' : 'Slöjd'));
    const { reload, begin } = held();
    const tree = await drawn('ella', reload);
    const finish = await begin(tree);
    await act(async () => tree.update(screen('liam', reload)));
    await settle();
    await finish();
    expect(texts(tree)).toContain('Slöjd');
    expect(texts(tree)).not.toContain('Matematik');
    expect(tree.root.findByType(RefreshControl).props.refreshing).toBe(false);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
    await act(async () => tree.unmount());
  });

  it('leaves the week stepped to, not the one pulled', async () => {
    read.mockImplementation(async (id, week) => (week ? weekOf(id, 'Slöjd', week, '2026-W44') : weekOf(id, 'Matematik')));
    const { reload, begin } = held();
    const tree = await drawn('ella', reload);
    await press(tree, t('childSchedule.week'));
    const finish = await begin(tree);
    await press(tree, '›');
    await finish();
    expect(texts(tree)).toContain('Slöjd');
    expect(texts(tree)).not.toContain('Matematik');
    expect(tree.root.findByType(RefreshControl).props.refreshing).toBe(false);
    await act(async () => tree.unmount());
  });

  it('reads the week again when the reader stayed', async () => {
    const { reload, begin } = held();
    const tree = await drawn('ella', reload);
    const finish = await begin(tree);
    read.mockImplementation(async (id) => weekOf(id, 'Engelska'));
    await finish();
    expect(texts(tree)).toContain('Engelska');
    await act(async () => tree.unmount());
  });
});

describe('a child who has not started yet', () => {
  it('says the class and its first day, and nothing of it when there is none to come', async () => {
    read.mockImplementation(async (id) => ({ ...weekOf(id, 'Matematik'), upcomingClass: { name: '7A', from: '2027-08-16' } }));
    const tree = await drawn();
    expect(texts(tree)).toContain(t('childSchedule.upcomingClass', { className: '7A', date: '16 augusti 2027' }));
    await act(async () => tree.unmount());
    read.mockImplementation(async (id) => ({ ...weekOf(id, 'Matematik'), upcomingClass: null }));
    const later = await drawn();
    expect(texts(later)).not.toContain('Klass 7A');
    await act(async () => later.unmount());
  });
});

describe('a planned change of class', () => {
  const planned = (classChange: NonNullable<FamilySchedule['classChange']>) =>
    read.mockImplementation(async (id) => ({ ...weekOf(id, 'Matematik'), classChange }));

  it('says a move from the class the child is in, and a start, and nothing when there is none', async () => {
    planned({ kind: 'MOVE', date: '2027-03-15', className: '7B', currentClassName: '7A' });
    const moving = await drawn();
    const name = weekOf('ella', 'Matematik').student.firstName;
    expect(texts(moving)).toContain(t('childSchedule.classMove', { name, className: '7B', current: '7A', date: '15 mars 2027' }));
    await act(async () => moving.unmount());

    planned({ kind: 'START', date: '2027-03-15', className: '7B', currentClassName: null });
    const starting = await drawn();
    expect(texts(starting)).toContain(t('childSchedule.classStart', { name, className: '7B', date: '15 mars 2027' }));
    await act(async () => starting.unmount());

    read.mockImplementation(async (id) => weekOf(id, 'Matematik'));
    const plain = await drawn();
    expect(texts(plain)).not.toContain('7B');
  });
});

describe('a lesson that was changed', () => {
  it('says in words that it was moved, is supervised study or is another group’s, and nothing on a lesson as laid', async () => {
    read.mockImplementation(async (id) => {
      const week = weekOf(id, 'Matematik');
      return {
        ...week,
        lessons: [{ ...week.lessons[0]!, movedFrom: { date: '2026-10-16', start: '10:15' }, movedHere: true, supervisedStudy: true }],
      };
    });
    const tree = await drawn();
    expect(texts(tree)).toContain('Självstudier · Flyttad från fre 16 okt 10:15 · Bytt lektion');
    await act(async () => tree.unmount());
    read.mockImplementation(async (id) => weekOf(id, 'Matematik'));
    const plain = await drawn();
    expect(texts(plain)).not.toContain('Flyttad');
    await act(async () => plain.unmount());
  });
});
