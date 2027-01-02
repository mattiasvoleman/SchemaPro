/**
 * "Kommande" on the schedule screen: asked only when chosen and for the child on screen, nothing asked for a child of
 * age, never one child's list under another, the rows kept when a read fails and taken down when it is refused, and a
 * row the build cannot draw said to be there.
 */
import React from 'react';
import { AppState, RefreshControl, Text, TouchableOpacity } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { NavigationContext } from 'expo-router/react-navigation';
import { translatorFor } from '../../i18n';
import { localDate } from '../../i18n/format';
import { ApiError } from '../../services/api';
import { fetchChildren } from '../../services/children';
import { fetchFamilyComing, type ComingItem, type FamilyComing } from '../../services/familyComing';
import { fetchFamilySchedule } from '../../services/familySchedule';
import { AppThemeProvider } from '../../theme/ThemeContext';
import type { ChildRow } from '../../types';
import { ChildScheduleScreen } from '../guardian/ChildScheduleScreen';
import { FamilyWeek } from './FamilyWeek';

jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../../context/LocaleContext', () => {
  // One object, built in the factory: a new t per render would read again without end.
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../context/AuthContext', () => {
  const value = { authState: { teacherId: 'guardian-1' } };
  return { useAuth: () => value };
});
jest.mock('../../i18n/format', () => ({ ...jest.requireActual('../../i18n/format'), localDate: jest.fn() }));
jest.mock('../../services/children', () => ({ ...jest.requireActual('../../services/children'), fetchChildren: jest.fn() }));
jest.mock('../../services/familySchedule', () => ({ ...jest.requireActual('../../services/familySchedule'), fetchFamilySchedule: jest.fn() }));
jest.mock('../../services/familyComing', () => ({ ...jest.requireActual('../../services/familyComing'), fetchFamilyComing: jest.fn() }));
jest.mock('../../services/schoolMenu', () => ({ ...jest.requireActual('../../services/schoolMenu'), fetchSchoolMenu: jest.fn(async () => ({ days: [] })) }));

const t = translatorFor('sv');
const week = jest.mocked(fetchFamilySchedule);
const read = jest.mocked(fetchFamilyComing);
const day = jest.mocked(localDate);

const item = (id: string, date: string, over: Partial<ComingItem> = {}): ComingItem => ({
  type: 'EXAM',
  id,
  date,
  subject: 'Matematik',
  subjectColor: null,
  title: `Rubrik ${id}`,
  details: null,
  start: null,
  end: null,
  cancelled: false,
  ...over,
});
const listOf = (studentId: string, items: ComingItem[], over: Partial<FamilyComing> = {}): FamilyComing => ({
  student: { id: studentId, firstName: studentId === 'liam' ? 'Liam' : 'Ella' },
  today: '2026-10-20',
  from: '2026-10-20',
  to: '2026-12-14',
  ofAge: false,
  items,
  ...over,
});

type Tree = TestRenderer.ReactTestRenderer;
const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
const texts = (tree: Tree): string =>
  tree.root
    .findAllByType(Text)
    .map((node) => [node.props.children].flat().filter((child) => typeof child === 'string' || typeof child === 'number').join(''))
    .join('\n');
const buttons = (tree: Tree, label: string) =>
  tree.root.findAllByType(TouchableOpacity).filter((node) => node.findAllByType(Text).some((text) => text.props.children === label));
const press = async (tree: Tree, label: string) => {
  await act(async () => {
    buttons(tree, label)[0]!.props.onPress();
  });
  await settle();
};
const draw = async (node: React.JSX.Element): Promise<Tree> => {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(<AppThemeProvider>{node}</AppThemeProvider>);
  });
  await settle();
  return tree;
};
const screen = (studentId: string, props: { listName?: string; ofAgeName?: string } = {}) => (
  <FamilyWeek studentId={studentId} title="Schema" subtitle="Veckan" {...props} />
);
const opened = async (studentId = 'ella', props: { listName?: string; ofAgeName?: string } = {}) => {
  const tree = await draw(screen(studentId, props));
  await press(tree, t('coming.title'));
  return tree;
};
/** The listeners still subscribed: one that was removed hears nothing, as in the app. */
const listening = new Set<(state: string) => void>();
/** The app coming to the front, as each listener on the app's state hears it. */
const toFront = async () => {
  await act(async () => {
    for (const handler of [...listening]) handler('active');
  });
  await settle();
};
const pull = async (tree: Tree) => {
  await act(async () => {
    await tree.root.findByType(RefreshControl).props.onRefresh();
  });
  await settle();
};

beforeEach(() => {
  listening.clear();
  jest.mocked(AppState.addEventListener).mockReset();
  jest.mocked(AppState.addEventListener).mockImplementation(((_type: string, handler: (state: string) => void) => {
    listening.add(handler);
    return { remove: () => void listening.delete(handler) };
  }) as never);
  day.mockReturnValue('2026-10-20');
  week.mockReset();
  // The week is not what is under test: it fails, so that its sentence would show wherever it leaked.
  week.mockRejectedValue(new TypeError('Network request failed'));
  read.mockReset();
  read.mockImplementation(async (id) => listOf(id, [item(`${id}-a`, '2026-10-22')]));
});

describe('the Kommande view', () => {
  it('asks only once it is chosen, for this pupil, and draws the rows by week without the week’s own sentence', async () => {
    read.mockResolvedValue(
      listOf('ella', [
        item('a', '2026-12-31', { type: 'PLANNED_EXAM', start: '08:30', end: '10:00' }),
        item('b', '2027-01-04', { type: 'HOMEWORK', title: null, details: 'Läs sidan 4', cancelled: true }),
      ]),
    );
    const tree = await draw(screen('ella'));
    expect(read).not.toHaveBeenCalled();
    await press(tree, t('coming.title'));
    expect(read.mock.calls).toEqual([['ella', null]]);
    const shown = texts(tree);
    expect(shown).toContain('Vecka 53 · 28 dec–3 jan');
    expect(shown).toContain('Vecka 1 · 4 jan–10 jan');
    expect(shown).toContain('torsdag 31 december · Matematik');
    expect(shown).toContain('Bokat prov · 08:30–10:00');
    expect(shown).toContain('Läs sidan 4');
    expect(shown).toContain(t('coming.cancelled'));
    expect(shown).toContain('Visar 20 okt–14 dec');
    expect(shown).not.toContain(t('childSchedule.loadError'));
    await act(async () => tree.unmount());
  });

  it('does not carry the week’s sentence over into Kommande', async () => {
    week.mockResolvedValueOnce({
      student: { id: 'ella', firstName: 'Ella' },
      week: { from: '2026-10-19', to: '2026-10-25', isoWeek: '2026-W43' },
      today: '2026-10-20',
      bounds: { earliest: '2026-08-17', latest: null },
      timezone: 'Europe/Stockholm',
      lessons: [],
      lunches: [],
      rasts: [],
    });
    const tree = await draw(screen('ella'));
    await pull(tree);
    expect(texts(tree)).toContain(t('childSchedule.loadError'));
    await press(tree, t('coming.title'));
    expect(texts(tree)).not.toContain(t('childSchedule.loadError'));
    await press(tree, t('childSchedule.today'));
    expect(texts(tree)).toContain(t('childSchedule.loadError'));
    await act(async () => tree.unmount());
  });

  it('writes the years where the period passes a new year', async () => {
    read.mockResolvedValue(listOf('ella', [], { from: '2026-12-31', to: '2027-12-31' }));
    const tree = await opened();
    expect(texts(tree)).toContain('Visar 31 dec 2026–31 dec 2027');
    await act(async () => tree.unmount());
  });

  it('says when nothing is ahead', async () => {
    read.mockResolvedValue(listOf('ella', []));
    const tree = await opened();
    expect(texts(tree)).toContain(t('coming.empty'));
    await act(async () => tree.unmount());
  });

  it('says that there is more than it can draw, never that there is nothing', async () => {
    read.mockResolvedValue(listOf('ella', [item('a', '2026-10-22', { type: 'FIELD_TRIP' as ComingItem['type'] })]));
    const tree = await opened();
    expect(texts(tree)).toContain(t('coming.update'));
    expect(texts(tree)).not.toContain(t('coming.empty'));
    expect(texts(tree)).not.toContain('Rubrik a');
    await act(async () => tree.unmount());
  });

  it('empties the list before another child is asked for, and drops a late answer about the one left', async () => {
    let late!: (value: FamilyComing) => void;
    const commits: string[] = [];
    let tree!: Tree;
    const watched = (studentId: string, listName: string) => (
      <AppThemeProvider>
        <React.Profiler id="screen" onRender={() => (tree ? commits.push(texts(tree)) : undefined)}>
          {screen(studentId, { listName })}
        </React.Profiler>
      </AppThemeProvider>
    );
    await act(async () => {
      tree = TestRenderer.create(watched('ella', 'Ella'));
    });
    await settle();
    await press(tree, t('coming.title'));
    expect(texts(tree)).toContain('Rubrik ella-a');
    read.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    // A pull still out when the reader moves on: not awaited, since it has not answered.
    await act(async () => {
      void tree.root.findByType(RefreshControl).props.onRefresh();
    });
    await act(async () => tree.update(watched('liam', 'Liam')));
    await settle();
    await act(async () => late(listOf('ella', [item('late', '2026-10-22')])));
    expect(texts(tree)).toContain(t('coming.titleFor', { name: 'Liam' }));
    // Not in any commit on the way either: the first one under Liam's name comes before the reset.
    expect(commits.filter((drawn) => drawn.includes(t('coming.titleFor', { name: 'Liam' })) && drawn.includes('Rubrik ella-a'))).toEqual([]);
    expect(commits.some((drawn) => drawn.includes(t('coming.titleFor', { name: 'Liam' })))).toBe(true);
    expect(texts(tree)).toContain('Rubrik liam-a');
    expect(texts(tree)).not.toContain('Rubrik ella-a');
    expect(texts(tree)).not.toContain('Rubrik late');
    await act(async () => tree.unmount());
  });

  it('keeps the rows when four weeks more cannot be read, and tries the same step again from the same button', async () => {
    const tree = await opened();
    read.mockRejectedValueOnce(new TypeError('Network request failed'));
    await press(tree, t('coming.showMore'));
    expect(texts(tree)).toContain('Rubrik ella-a');
    expect(texts(tree)).toContain(t('coming.loadError'));
    expect(texts(tree).indexOf(t('coming.loadError'))).toBeLessThan(texts(tree).indexOf('Rubrik ella-a'));
    await press(tree, t('coming.retry'));
    const further = { from: '2026-10-20', to: '2027-01-11' };
    expect(read.mock.calls.slice(1)).toEqual([
      ['ella', further],
      ['ella', further],
    ]);
    expect(texts(tree)).not.toContain(t('coming.loadError'));
    await act(async () => tree.unmount());
  });

  it.each([403, 404])('takes the rows down when a later read is refused with %i', async (status) => {
    const tree = await opened();
    read.mockRejectedValueOnce(new ApiError(status, 'x'));
    await pull(tree);
    expect(texts(tree)).not.toContain('Rubrik ella-a');
    expect(texts(tree)).toContain(t('coming.loadError'));
    await act(async () => tree.unmount());
  });

  it('reads Kommande, not the week, on a pull', async () => {
    const tree = await opened();
    const weeks = week.mock.calls.length;
    await pull(tree);
    expect(read).toHaveBeenCalledTimes(2);
    expect(week).toHaveBeenCalledTimes(weeks);
    await act(async () => tree.unmount());
  });

  it('reads again when the app comes to the front on another day, not on the same one', async () => {
    const tree = await opened();
    await toFront();
    expect(read).toHaveBeenCalledTimes(1);
    day.mockReturnValue('2026-10-21');
    await toFront();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
  });

  it('asks nothing behind another tab, and reads once when the tab is shown on a new day', async () => {
    let focused = true;
    let shownAgain: (() => void) | undefined;
    const navigation = {
      isFocused: () => focused,
      addListener: (_event: string, listener: () => void) => {
        shownAgain = listener;
        return () => undefined;
      },
    };
    const tree = await draw(<NavigationContext.Provider value={navigation as never}>{screen('ella')}</NavigationContext.Provider>);
    await press(tree, t('coming.title'));
    focused = false;
    day.mockReturnValue('2026-10-21');
    await toFront();
    expect(read).toHaveBeenCalledTimes(1);
    focused = true;
    await act(async () => shownAgain!());
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => shownAgain!());
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
  });

  it('asks nothing for a child of age, and says why', async () => {
    const tree = await opened('ella', { listName: 'Ella', ofAgeName: 'Ella' });
    expect(read).not.toHaveBeenCalled();
    expect(texts(tree)).toContain(t('coming.ofAge', { name: 'Ella' }));
    await pull(tree);
    expect(read).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  it('says the same of a child who came of age after the list of children was read', async () => {
    read.mockResolvedValue(listOf('ella', [], { ofAge: true }));
    const tree = await opened();
    expect(texts(tree)).toContain(t('coming.ofAge', { name: 'Ella' }));
    expect(texts(tree)).not.toContain(t('coming.empty'));
    await act(async () => tree.unmount());
  });

  it('hears nothing once the view is left, and one new day asks once however often the view was chosen', async () => {
    const tree = await opened();
    await press(tree, t('childSchedule.week'));
    day.mockReturnValue('2026-10-21');
    await toFront();
    expect(read).toHaveBeenCalledTimes(1);
    await press(tree, t('coming.title'));
    await press(tree, t('childSchedule.week'));
    await press(tree, t('coming.title'));
    const chosen = read.mock.calls.length;
    day.mockReturnValue('2026-10-22');
    await toFront();
    expect(read).toHaveBeenCalledTimes(chosen + 1);
    await act(async () => tree.unmount());
  });

  it('tries again at the next coming to the front when the read on a new day failed', async () => {
    const tree = await opened();
    day.mockReturnValue('2026-10-21');
    read.mockRejectedValueOnce(new TypeError('Network request failed'));
    await toFront();
    await toFront();
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => tree.unmount());
  });

  it('asks the next child at the gateway’s own range, whatever was taken for the one left', async () => {
    const tree = await draw(screen('ella'));
    await press(tree, t('coming.title'));
    await press(tree, t('coming.showMore'));
    await act(async () => tree.update(<AppThemeProvider>{screen('liam')}</AppThemeProvider>));
    await settle();
    expect(read.mock.calls.at(-1)).toEqual(['liam', null]);
    await act(async () => tree.unmount());
  });

  it('shuts the button while four weeks more are read', async () => {
    const tree = await opened();
    read.mockImplementationOnce(() => new Promise(() => undefined));
    await act(async () => buttons(tree, t('coming.showMore'))[0]!.props.onPress());
    expect(buttons(tree, t('coming.showMore'))[0]!.props.accessibilityState).toEqual({ busy: true, disabled: true });
    expect(buttons(tree, t('coming.showMore'))[0]!.props.disabled).toBe(true);
    await act(async () => tree.unmount());
  });

  it('offers another try at the longest period too, where there is no step left', async () => {
    read.mockResolvedValue(listOf('ella', [item('a', '2026-10-22')], { to: '2027-10-20' }));
    const tree = await opened();
    expect(buttons(tree, t('coming.showMore'))).toHaveLength(0);
    read.mockRejectedValueOnce(new TypeError('Network request failed'));
    await pull(tree);
    expect(buttons(tree, t('coming.retry'))).toHaveLength(1);
    await act(async () => tree.unmount());
  });

  it('keeps the measuring copy from the eye, the finger and the screen reader', async () => {
    read.mockResolvedValue(listOf('ella', [item('a', '2026-10-22', { details: 'Lång text' })]));
    const tree = await opened();
    const copy = tree.root.findAllByType(Text).find((node) => node.props.onTextLayout)!;
    let around = copy.parent;
    while (around && around.props.pointerEvents === undefined) around = around.parent;
    expect(around!.props).toMatchObject({ pointerEvents: 'none', accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' });
    expect([around!.props.style].flat()).toContainEqual(expect.objectContaining({ position: 'absolute', opacity: 0 }));
    await act(async () => tree.unmount());
  });

  it('cuts a long description to three lines, with a button only when something is hidden', async () => {
    read.mockResolvedValue(listOf('ella', [item('a', '2026-10-22', { details: 'Lång text' })]));
    const tree = await opened();
    const copies = () => tree.root.findAllByType(Text).filter((node) => node.props.children === 'Lång text');
    const measure = (count: number) =>
      act(async () => {
        copies()
          .find((node) => node.props.onTextLayout)!
          .props.onTextLayout({ nativeEvent: { lines: new Array(count).fill({}) } });
      });
    const visible = () => copies().find((node) => !node.props.onTextLayout)!;

    await measure(3);
    expect(buttons(tree, t('coming.showWhole'))).toHaveLength(0);
    await measure(7);
    expect(visible().props.numberOfLines).toBe(3);
    const button = () => tree.root.findAllByType(TouchableOpacity).find((node) => node.props.accessibilityState?.expanded !== undefined)!;
    expect(button().props.accessibilityState).toEqual({ expanded: false });
    await press(tree, t('coming.showWhole'));
    expect(visible().props.numberOfLines).toBeUndefined();
    expect(button().props.accessibilityState).toEqual({ expanded: true });
    await press(tree, t('coming.showLess'));
    expect(visible().props.numberOfLines).toBe(3);
    await act(async () => tree.unmount());
  });
});

describe('the guardian’s schedule screen', () => {
  const ELLA: ChildRow = { linkId: 'k1', id: 'ella', firstName: 'Ella', lastName: 'Nord', isActive: true };
  const LIAM: ChildRow = { linkId: 'k2', id: 'liam', firstName: 'Liam', lastName: 'Nord', isActive: true, ofAge: true };

  it('does not name the list where there is one child', async () => {
    jest.mocked(fetchChildren).mockResolvedValue([ELLA]);
    const tree = await draw(<ChildScheduleScreen />);
    await press(tree, t('coming.title'));
    expect(texts(tree)).not.toContain(t('coming.titleFor', { name: 'Ella' }));
    expect(texts(tree)).toContain('Rubrik ella-a');
    await act(async () => tree.unmount());
  });

  it('keeps the next child’s list when the reader moves on while a pull is still reading the children', async () => {
    jest.mocked(fetchChildren).mockResolvedValue([ELLA, { ...LIAM, ofAge: false }]);
    const tree = await draw(<ChildScheduleScreen />);
    await press(tree, t('coming.title'));
    let release!: () => void;
    jest.mocked(fetchChildren).mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve([ELLA, { ...LIAM, ofAge: false }]))));
    await act(async () => {
      void tree.root.findByType(RefreshControl).props.onRefresh();
    });
    await press(tree, 'Liam');
    await act(async () => release());
    await settle();
    expect(texts(tree)).toContain('Rubrik liam-a');
    expect(read.mock.calls.map(([id]) => id)).toEqual(['ella', 'liam']);
    await act(async () => tree.unmount());
  });

  it('names whose it is with a second child, and asks nothing for the one of age', async () => {
    jest.mocked(fetchChildren).mockResolvedValue([ELLA, LIAM]);
    const tree = await draw(<ChildScheduleScreen />);
    await press(tree, t('coming.title'));
    expect(texts(tree)).toContain(t('coming.titleFor', { name: 'Ella' }));
    await press(tree, 'Liam');
    expect(texts(tree)).toContain(t('coming.titleFor', { name: 'Liam' }));
    expect(texts(tree)).toContain(t('coming.ofAge', { name: 'Liam' }));
    expect(texts(tree)).not.toContain('Rubrik ella-a');
    expect(read.mock.calls).toEqual([['ella', null]]);
    await act(async () => tree.unmount());
  });

  it('names two children with the same first name in full: on the chips, over the list and where the child is of age', async () => {
    jest.mocked(fetchChildren).mockResolvedValue([ELLA, { ...LIAM, firstName: 'Ella', lastName: 'Berg' }]);
    const tree = await draw(<ChildScheduleScreen />);
    await press(tree, t('coming.title'));
    expect(texts(tree)).toContain(t('coming.titleFor', { name: 'Ella Nord' }));
    await press(tree, 'Ella Berg');
    expect(texts(tree)).toContain(t('childSchedule.title', { name: 'Ella Berg' }));
    expect(texts(tree)).toContain(t('coming.ofAge', { name: 'Ella Berg' }));
    await act(async () => tree.unmount());
  });

  it('names the child as the chips do also where only the answer says they are of age', async () => {
    jest.mocked(fetchChildren).mockResolvedValue([ELLA, { ...LIAM, firstName: 'Ella', lastName: 'Berg', ofAge: false }]);
    read.mockImplementation(async (id) => listOf(id, [], { ofAge: true }));
    const tree = await draw(<ChildScheduleScreen />);
    await press(tree, t('coming.title'));
    expect(texts(tree)).toContain(t('coming.ofAge', { name: 'Ella Nord' }));
    await act(async () => tree.unmount());
  });

  it('adds the class where two children have the same first and last name', async () => {
    jest.mocked(fetchChildren).mockResolvedValue([
      { ...ELLA, className: '7B' },
      { ...LIAM, firstName: 'Ella', className: '8A', ofAge: false },
    ]);
    const tree = await draw(<ChildScheduleScreen />);
    await press(tree, t('coming.title'));
    expect(texts(tree)).toContain(t('coming.titleFor', { name: 'Ella Nord, 7B' }));
    await press(tree, 'Ella Nord, 8A');
    expect(texts(tree)).toContain(t('childSchedule.title', { name: 'Ella Nord, 8A' }));
    await act(async () => tree.unmount());
  });
});

describe('a tap on the notice of the daily summary (comingAsked)', () => {
  const asked = (count: number) => <FamilyWeek studentId="ella" title="Schema" subtitle="Veckan" comingAsked={count} />;

  it('shows Kommande, reads it anew at the next tap, and shows it again after the week was chosen', async () => {
    const tree = await draw(asked(0));
    expect(read).not.toHaveBeenCalled();
    const tap = async (count: number) => {
      await act(async () => tree.update(<AppThemeProvider>{asked(count)}</AppThemeProvider>));
      await settle();
    };

    await tap(1);
    expect(texts(tree)).toContain('Rubrik ella-a');
    expect(read).toHaveBeenCalledTimes(1);

    // Already on screen: read again, since the notice says it has changed.
    read.mockResolvedValue(listOf('ella', [item('ny', '2026-10-23')]));
    await tap(2);
    expect(read).toHaveBeenCalledTimes(2);
    expect(texts(tree)).toContain('Rubrik ny');

    await press(tree, t('childSchedule.week'));
    expect(texts(tree)).not.toContain('Rubrik ny');
    await tap(3);
    expect(texts(tree)).toContain('Rubrik ny');
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => tree.unmount());
  });

  it('opens on Kommande when the tap came before the screen was drawn, and asks nothing for a child of age', async () => {
    const tree = await draw(asked(1));
    expect(texts(tree)).toContain('Rubrik ella-a');
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => tree.unmount());

    read.mockClear();
    const ofAge = await draw(<FamilyWeek studentId="liam" title="Schema" subtitle="Veckan" ofAgeName="Liam" comingAsked={1} />);
    expect(texts(ofAge)).toContain(t('coming.ofAge', { name: 'Liam' }));
    expect(read).not.toHaveBeenCalled();
    await act(async () => ofAge.unmount());
  });

  it('is passed on by the guardian’s schedule screen', async () => {
    jest.mocked(fetchChildren).mockResolvedValue([{ linkId: 'k1', id: 'ella', firstName: 'Ella', lastName: 'Nord', isActive: true }]);
    const tree = await draw(<ChildScheduleScreen comingAsked={1} />);
    expect(texts(tree)).toContain('Rubrik ella-a');
    await act(async () => tree.unmount());
  });
});
