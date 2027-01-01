/**
 * The pupil's own attendance in the app: every figure says what it is counted on, another läsår is asked for and nothing
 * of the last one stands under its name, a failure keeps nothing from before, and the tab is in the pupil's shell.
 */
import React from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, Platform, RefreshControl } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import type { OwnAttendanceYear } from '../../services/ownAttendance';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
/** The screen's focus effect and what it gave back, so a test can leave the screen and come back. */
const mockFocus: { effect: (() => void | (() => void)) | null; blur: void | (() => void) } = { effect: null, blur: undefined };
jest.mock('expo-router', () => ({
  Tabs: Object.assign(({ children }: { children: unknown }) => children, { Screen: () => null }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(() => {
      mockFocus.effect = effect;
      mockFocus.blur = effect();
      return () => mockFocus.blur?.();
    }, [effect]);
  },
}));
let mockLocale: 'sv' | 'en' = 'sv';
jest.mock('../../context/LocaleContext', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { translatorFor: of } = require('../../i18n');
  const values = { sv: { t: of('sv'), locale: 'sv' }, en: { t: of('en'), locale: 'en' } };
  return { useI18n: () => values[mockLocale] };
});
jest.mock('../../services/ownAttendance', () => ({ ...jest.requireActual('../../services/ownAttendance'), fetchOwnAttendanceYear: jest.fn() }));
jest.mock('../../services/supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

import { fetchOwnAttendanceYear } from '../../services/ownAttendance';
import { ApiError } from '../../services/api';
import { StudentAttendanceScreen } from './StudentAttendanceScreen';
import StudentLayout from '../../../app/(student)/_layout';
import AttendanceRoute from '../../../app/(student)/attendance';
import { Tabs } from 'expo-router';

type Tree = TestRenderer.ReactTestRenderer;
type Instance = TestRenderer.ReactTestInstance;

const t = translatorFor('sv');
const fetchYear = fetchOwnAttendanceYear as jest.Mock;

const sums = (excusedMinutes: number, unexcusedMinutes: number, lateCount: number) => ({ excusedMinutes, unexcusedMinutes, lateCount });
const lesson = (mark: 'ABSENT' | 'EXCUSED' | 'LATE', subject = 'Matematik') => ({ start: '08:10', end: '08:55', subject, mark, cover: null });
const YEARS = [{ id: 'y2', name: '2026/27' }, { id: 'y1', name: '2025/26' }];
const view = (over: Partial<OwnAttendanceYear> = {}): OwnAttendanceYear => ({
  year: { id: 'y2', name: '2026/27', from: '2026-08-18', to: '2026-10-14' },
  years: YEARS,
  purgedBefore: null,
  marked: 60,
  attended: 57,
  months: [
    { month: '2026-10', lessons: 20, unreported: 0, sums: sums(45, 45, 1), days: [{ date: '2026-10-14', sums: sums(45, 45, 1), lessons: [lesson('ABSENT'), lesson('EXCUSED', 'Svenska'), lesson('LATE', 'Idrott')] }] },
    { month: '2026-09', lessons: 40, unreported: 0, sums: sums(0, 45, 0), days: [{ date: '2026-09-02', sums: sums(0, 45, 0), lessons: [lesson('ABSENT', 'Slöjd')] }] },
  ],
  ...over,
});
const LAST = view({ year: { id: 'y1', name: '2025/26', from: '2025-08-19', to: '2026-06-12' }, marked: 1, attended: 1, months: [{ month: '2026-06', lessons: 1, unreported: 0, sums: sums(0, 0, 0), days: [] }] });

const texts = (tree: Tree): string[] =>
  tree.root.findAll((n) => (n.type as unknown) === 'Text').map((n) => n.children.filter((child): child is string => typeof child === 'string').join(''));
const ancestors = (node: Instance): Instance[] => (node.parent ? [node.parent, ...ancestors(node.parent)] : []);

async function press(tree: Tree, label: string): Promise<void> {
  const node = tree.root.findAll((n) => (n.type as unknown) === 'Text' && n.children.join('') === label)[0];
  if (!node) throw new Error(`no "${label}"`);
  await act(async () => {
    [node, ...ancestors(node)].find((n) => typeof n.props.onPress === 'function')!.props.onPress();
  });
}

async function render(): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(<StudentAttendanceScreen />);
  });
  await act(async () => undefined);
  return tree;
}

/** An answer held back until the test lets it go. */
function held<T>(): { promise: Promise<T>; give: (value: T) => void } {
  let give!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (give = resolve));
  return { promise, give };
}

const chips = (tree: Tree) =>
  tree.root
    .findAll((n) => (n.type as unknown) === 'View' && n.props.accessibilityState?.selected !== undefined)
    .map((n) => [n.props.accessibilityLabel, n.props.accessibilityState.selected]);

let appState: ((state: string) => void) | null = null;
const platform = Platform.OS;

beforeEach(() => {
  mockLocale = 'sv';
  jest.clearAllMocks();
  fetchYear.mockReset();
  fetchYear.mockResolvedValue(view());
  appState = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (state: string) => void) => {
    appState = listener;
    return { remove: () => (appState = null) };
  }) as never);
});
afterEach(() => {
  Platform.OS = platform;
});

describe('what the figures rest on', () => {
  it('says the läsår, the rate with its lessons, and for each month how many of its lessons the pupil was at', async () => {
    const tree = await render();
    expect(fetchYear).toHaveBeenCalledWith(null);
    const lines = texts(tree);
    expect(lines).toEqual(
      expect.arrayContaining([
        'Läsåret 2026/27: 18 augusti 2026 – 14 oktober 2026',
        'Närvarograd',
        '95\u00a0%',
        '57 av 60 registrerade lektioner',
        t('studentAttendance.recordedNote'),
        t('studentAttendance.lateNote'),
        t('studentAttendance.wrongNote'),
        'Oktober 2026',
        'Du var med på 18 av 20 registrerade lektioner.',
        'September 2026',
        'Du var med på 39 av 40 registrerade lektioner.',
      ]),
    );
    // The rate and its basis are read as one.
    const rate = tree.root.findAll((n) => (n.type as unknown) === 'View' && n.props.accessible === true).map((n) => n.findAll((c) => (c.type as unknown) === 'Text').map((c) => c.children.join('')));
    expect(rate).toContainEqual(['Närvarograd', '95\u00a0%', '57 av 60 registrerade lektioner']);
    // Never the guardian's words: how many lessons nobody has marked is not in the answer.
    expect(lines.join(' ')).not.toMatch(/Alla \d+ lektioner är rapporterade|inte rapporterad|Ingen rapporterad frånvaro/);
    await act(async () => tree.unmount());
  });

  it('opens the newest month and writes each mark as a word', async () => {
    const tree = await render();
    const lines = texts(tree);
    expect(lines).toEqual(expect.arrayContaining(['Onsdag 14 oktober', '08:10–08:55', 'Matematik', 'Svenska', 'Idrott', 'Sen ankomst', 'Dölj lektionerna i oktober 2026', 'Visa lektionerna i september 2026']));
    expect(lines).not.toContain('Slöjd');
    await press(tree, 'Visa lektionerna i september 2026');
    expect(texts(tree)).toContain('Slöjd');
    await act(async () => tree.unmount());
  });

  it('says one lesson in words of its own, and in English', async () => {
    fetchYear.mockResolvedValue(LAST);
    const tree = await render();
    expect(texts(tree)).toEqual(expect.arrayContaining(['1 av 1 registrerad lektion', 'Du var med på 1 av 1 registrerad lektion.', '100\u00a0%']));
    await act(async () => tree.unmount());
    mockLocale = 'en';
    const english = await render();
    expect(texts(english)).toEqual(expect.arrayContaining(['My attendance', '100%', '1 of 1 recorded lesson', 'You were at 1 of 1 recorded lesson.']));
    await act(async () => english.unmount());
  });

  it('gives no rate for a läsår where nothing is marked, and says that the school has purged', async () => {
    fetchYear.mockResolvedValue(view({ marked: 0, attended: 0, months: [], purgedBefore: '2026-10-01' }));
    const tree = await render();
    const lines = texts(tree);
    expect(lines).toEqual(expect.arrayContaining(['Ingen närvaro registrerad', 'Närvaro före 1 oktober 2026 är gallrad enligt skolans beslut.']));
    expect(lines).not.toContain('Närvarograd');
    expect(lines.join(' ')).not.toMatch(/NaN|%/);
    await act(async () => tree.unmount());
  });

  it('says that the school has had no läsår yet', async () => {
    fetchYear.mockResolvedValue(view({ year: null, years: [], marked: 0, attended: 0, months: [], purgedBefore: '2026-10-01' }));
    const tree = await render();
    expect(texts(tree)).toEqual(
      expect.arrayContaining(['Inget läsår att visa', 'Din närvaro visas när skolans läsår har börjat. Närvaro före 1 oktober 2026 är gallrad enligt skolans beslut.']),
    );
    expect(chips(tree)).toEqual([]);
    await act(async () => tree.unmount());
  });
});

describe('another läsår', () => {
  it('is offered only when there is more than one', async () => {
    fetchYear.mockResolvedValue(view({ years: YEARS.slice(0, 1) }));
    const tree = await render();
    expect(chips(tree)).toEqual([]);
    await act(async () => tree.unmount());
  });

  it('is asked for by its id, with nothing of the last one on the screen meanwhile', async () => {
    const tree = await render();
    expect(chips(tree)).toEqual([['Läsåret 2026/27', true], ['Läsåret 2025/26', false]]);
    const next = held<OwnAttendanceYear>();
    fetchYear.mockReturnValue(next.promise);
    await press(tree, '2025/26');
    expect(fetchYear).toHaveBeenLastCalledWith('y1');
    expect(chips(tree)).toEqual([['Läsåret 2026/27', false], ['Läsåret 2025/26', true]]);
    expect(texts(tree)).not.toContain('57 av 60 registrerade lektioner');
    expect(tree.root.findAllByType(ActivityIndicator)[0]!.props.accessibilityLabel).toBe('Hämtar närvaron');
    await act(async () => next.give(LAST));
    expect(texts(tree)).toContain('Läsåret 2025/26: 19 augusti 2025 – 12 juni 2026');
    // The one shown is not asked for again.
    fetchYear.mockClear();
    await press(tree, '2025/26');
    expect(fetchYear).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('1 av 1 registrerad lektion');
    await act(async () => tree.unmount());
  });

  it('shows the one chosen last, whichever answers last', async () => {
    const first = held<OwnAttendanceYear>();
    const tree = await render();
    fetchYear.mockReturnValueOnce(first.promise);
    await press(tree, '2025/26');
    await press(tree, '2026/27');
    await act(async () => first.give(LAST));
    expect(texts(tree)).toContain('57 av 60 registrerade lektioner');
    expect(chips(tree)).toEqual([['Läsåret 2026/27', true], ['Läsåret 2025/26', false]]);
    await act(async () => tree.unmount());
  });
});

describe('asking again', () => {
  it('shows a failure and nothing from before, keeps the läsår to choose, and tries the same one again', async () => {
    Platform.OS = 'ios';
    const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const tree = await render();
    expect(said).not.toHaveBeenCalled();
    fetchYear.mockRejectedValue(new Error('offline'));
    await press(tree, '2025/26');
    await act(async () => undefined);
    const lines = texts(tree);
    expect(lines).toEqual(expect.arrayContaining(['Din närvaro kunde inte hämtas', 'Ingenting i din närvaro har ändrats.', '2026/27', '2025/26']));
    expect(lines.join(' ')).not.toContain('registrerade lektioner.');
    expect(said).toHaveBeenCalledWith('Din närvaro kunde inte hämtas. Ingenting i din närvaro har ändrats.');
    fetchYear.mockResolvedValue(LAST);
    await press(tree, 'Försök igen');
    expect(fetchYear).toHaveBeenLastCalledWith('y1');
    expect(texts(tree)).toContain('1 av 1 registrerad lektion');
    await act(async () => tree.unmount());
  });

  it('keeps what was read when it could not be read again, says so, and takes the words away when it could', async () => {
    Platform.OS = 'ios';
    const said = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const words = 'Din närvaro kunde inte hämtas igen. Det här är det som hämtades senast.';
    const tree = await render();
    fetchYear.mockRejectedValue(new Error('offline'));
    await act(async () => appState!('active'));
    await act(async () => appState!('active'));
    expect(texts(tree)).toEqual(expect.arrayContaining([words, '57 av 60 registrerade lektioner']));
    expect(texts(tree)).not.toContain('Din närvaro kunde inte hämtas');
    expect(said.mock.calls).toEqual([[words]]);
    fetchYear.mockResolvedValue(view());
    await act(async () => appState!('active'));
    expect(texts(tree)).toContain('57 av 60 registrerade lektioner');
    expect(texts(tree)).not.toContain(words);
    await act(async () => tree.unmount());
  });

  it('goes to today’s läsår when the one chosen is no longer there', async () => {
    const tree = await render();
    fetchYear.mockRejectedValueOnce(new ApiError(404, 'gone'));
    await press(tree, '2025/26');
    await act(async () => undefined);
    await press(tree, 'Försök igen');
    await act(async () => undefined);
    expect(fetchYear.mock.calls.slice(1)).toEqual([['y1'], [null]]);
    expect(texts(tree)).toContain('57 av 60 registrerade lektioner');
    await act(async () => tree.unmount());
  });

  it('asks when the screen and the app are come back to, and on a pull, and drops an answer that comes after leaving', async () => {
    const tree = await render();
    expect(fetchYear).toHaveBeenCalledTimes(1);
    await act(async () => appState!('background'));
    expect(fetchYear).toHaveBeenCalledTimes(1);
    await act(async () => appState!('active'));
    expect(fetchYear).toHaveBeenCalledTimes(2);
    const late = held<OwnAttendanceYear>();
    fetchYear.mockReturnValueOnce(late.promise);
    await act(async () => {
      void tree.root.findAllByType(RefreshControl)[0]!.props.onRefresh();
    });
    expect(fetchYear).toHaveBeenCalledTimes(3);
    await act(async () => mockFocus.blur?.());
    expect(appState).toBeNull();
    await act(async () => late.give(LAST));
    expect(texts(tree)).toContain('57 av 60 registrerade lektioner');
    await act(async () => {
      mockFocus.blur = mockFocus.effect!();
    });
    expect(fetchYear).toHaveBeenCalledTimes(4);
    await act(async () => tree.unmount());
  });
});

it('is a tab of the pupil’s shell, and the tab is this screen', async () => {
  let shell!: Tree;
  await act(async () => {
    shell = TestRenderer.create(<StudentLayout />);
  });
  const tabs = shell.root.findAllByType(Tabs.Screen as React.ComponentType).map((n) => [n.props.name, n.props.options.href === null ? null : n.props.options.title]);
  expect(tabs.slice(0, 2)).toEqual([['schedule', t('tabs.schedule')], ['attendance', t('tabs.attendance')]]);
  expect(AttendanceRoute).toBe(StudentAttendanceScreen);
  await act(async () => shell.unmount());
});
