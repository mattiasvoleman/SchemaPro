/**
 * The child's attendance in the app (N1).
 *
 * The page says why whenever it shows nothing, never says "no absence" without
 * saying how many lessons are not reported, keeps nothing from an earlier ask
 * when a new one fails or the screen is left, and is reached from the Barn tab.
 * The screens are rendered whole, with the services under them replaced.
 */
import React from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, RefreshControl } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { translatorFor } from '../../i18n';
import type { ChildRow } from '../../types';
import type { AttendanceMonth, ChildAttendance } from '../../services/childAttendance';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

let mockParams: { studentId?: string } = {};
const mockRouter = { push: jest.fn(), navigate: jest.fn(), setParams: jest.fn() };
/** The screen's focus effect and what it gave back, so a test can leave the screen and come back. */
const mockFocus: { effect: (() => void | (() => void)) | null; blur: void | (() => void) } = { effect: null, blur: undefined };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(() => {
      mockFocus.effect = effect;
      mockFocus.blur = effect();
      return () => mockFocus.blur?.();
    }, [effect]);
  },
}));
jest.mock('../../context/AuthContext', () => {
  const value = { authState: { isAuthenticated: true, teacherId: 'g1', role: 'GUARDIAN' }, isLoading: false };
  return { useAuth: () => value };
});
jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../services/children', () => ({ ...jest.requireActual('../../services/children'), fetchChildren: jest.fn() }));
jest.mock('../../services/childAttendance', () => ({ ...jest.requireActual('../../services/childAttendance'), fetchChildAttendance: jest.fn() }));
jest.mock('../../services/absenceReports', () => ({
  ...jest.requireActual('../../services/absenceReports'),
  fetchAbsenceReports: jest.fn(async () => []),
}));
jest.mock('../../services/supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));

import { fetchChildren } from '../../services/children';
import { fetchChildAttendance } from '../../services/childAttendance';
import { ChildAttendanceScreen } from './ChildAttendanceScreen';
import { GuardianHomeScreen } from './GuardianHomeScreen';

type Tree = TestRenderer.ReactTestRenderer;
type Instance = TestRenderer.ReactTestInstance;

const t = translatorFor('sv');

const ELLA: ChildRow = { linkId: 'k1', id: 'c1', firstName: 'Ella', lastName: 'Svensson', isActive: true };
const LIAM: ChildRow = { linkId: 'k2', id: 'c2', firstName: 'Liam', lastName: 'Svensson', isActive: true };

const month = (over: Partial<AttendanceMonth> = {}): AttendanceMonth => ({
  month: '2026-10',
  lessons: 40,
  unreported: 0,
  sums: { excusedMinutes: 0, unexcusedMinutes: 0, lateCount: 0 },
  days: [],
  ...over,
});

const shared = (months: AttendanceMonth[], over: Partial<Extract<ChildAttendance, { state: 'SHARED' }>> = {}): ChildAttendance => ({
  state: 'SHARED',
  today: '2026-10-14',
  from: '2026-08-18',
  to: '2027-06-11',
  yearName: '2026/27',
  cutByRetention: false,
  months,
  ...over,
});

/** Every string drawn, one line per Text. */
const texts = (tree: Tree): string[] =>
  tree.root
    .findAll((n) => (n.type as unknown) === 'Text')
    .map((n) => n.children.filter((child): child is string => typeof child === 'string').join(''));

const ancestors = (node: Instance): Instance[] => (node.parent ? [node.parent, ...ancestors(node.parent)] : []);

async function press(tree: Tree, label: string): Promise<void> {
  const node = tree.root.findAll((n) => (n.type as unknown) === 'Text' && n.children.join('') === label)[0];
  if (!node) throw new Error(`no "${label}"`);
  const target = [node, ...ancestors(node)].find((n) => typeof n.props.onPress === 'function')!;
  await act(async () => {
    target.props.onPress();
  });
}

async function render(Screen: React.ComponentType = ChildAttendanceScreen): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(<Screen />);
  });
  await act(async () => undefined);
  return tree;
}

const children = fetchChildren as jest.Mock;
const attendance = fetchChildAttendance as jest.Mock;
let appState: ((state: string) => void) | null = null;

beforeEach(() => {
  mockParams = { studentId: 'c1' };
  jest.clearAllMocks();
  children.mockResolvedValue([ELLA]);
  attendance.mockResolvedValue(shared([month()]));
  appState = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (state: string) => void) => {
    appState = listener;
    return { remove: () => (appState = null) };
  }) as never);
});

describe('why nothing is shown', () => {
  it.each([
    ['the school does not share it', { state: 'NOT_SHARED' }, ['Skolan visar inte närvaron här', 'Kontakta skolan om du vill veta hur det har sett ut för Ella.']],
    ['the child is of age', { state: 'OF_AGE' }, ['Ella är myndig', 'Närvaron visas inte längre för vårdnadshavare, inte heller för tidigare dagar.']],
    ['there is no school year', shared([], { from: null, to: null, yearName: null }), ['Inget läsår att visa', 'Närvaron visas när skolans läsår har börjat.']],
  ] as const)('says that %s', async (_name, answer, lines) => {
    attendance.mockResolvedValue(answer);
    const tree = await render();
    expect(texts(tree)).toEqual(expect.arrayContaining([...lines, 'Ella Svensson']));
    expect(texts(tree)).not.toContain(t('childAttendance.wrongNote'));
    await act(async () => tree.unmount());
  });

  it('says that there are no lessons yet, under the school year', async () => {
    attendance.mockResolvedValue(shared([]));
    const tree = await render();
    expect(texts(tree)).toEqual(
      expect.arrayContaining(['Läsåret 2026/27: 18 augusti 2026 – 11 juni 2027', 'Inga lektioner att visa', 'Här syns lektionerna för Ella när de är slut.']),
    );
    await act(async () => tree.unmount());
  });

  it('says from which day, when the school’s retention cuts the year', async () => {
    attendance.mockResolvedValue(shared([], { from: '2026-10-01', cutByRetention: true }));
    const tree = await render();
    expect(texts(tree)).toContain('Det som är äldre än 1 oktober 2026 visas inte. Skolan har bestämt hur länge närvaro sparas.');
    await act(async () => tree.unmount());
  });

  it('says that there is no child to show, and asks for nobody’s attendance', async () => {
    children.mockResolvedValue([{ ...ELLA, isActive: false }]);
    const tree = await render();
    expect(texts(tree)).toContain('Inga barn att visa');
    expect(attendance).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });
});

describe('a month is never a figure without its basis', () => {
  const lesson = (mark: 'ABSENT' | 'NOT_REPORTED') => ({ start: '08:00', end: '08:45', subject: 'Matematik', mark, cover: null });
  const day = (mark: 'ABSENT' | 'NOT_REPORTED') => ({ date: '2026-10-14', sums: null, lessons: [lesson(mark)] });

  const basisOf = async (over: Partial<AttendanceMonth>): Promise<string[]> => {
    attendance.mockResolvedValue(shared([month(over)]));
    const tree = await render();
    const lines = texts(tree);
    await act(async () => tree.unmount());
    return lines;
  };

  it('says "no reported absence" together with how many lessons that rests on', async () => {
    expect(await basisOf({})).toContain('Ingen rapporterad frånvaro. Alla 40 lektioner är rapporterade.');
    expect(await basisOf({ unreported: 3, days: [day('NOT_REPORTED')] })).toContain('Ingen rapporterad frånvaro. 3 av 40 lektioner är inte rapporterade.');
    expect(await basisOf({ unreported: 1, days: [day('NOT_REPORTED')] })).toContain('Ingen rapporterad frånvaro. 1 av 40 lektioner är inte rapporterad.');
  });

  it('leaves it out where a lesson says the child was away', async () => {
    const lines = await basisOf({ sums: { excusedMinutes: 0, unexcusedMinutes: 45, lateCount: 0 }, days: [day('ABSENT')] });
    expect(lines).toContain('Alla 40 lektioner är rapporterade.');
    expect(lines.join(' ')).not.toContain('Ingen rapporterad frånvaro');
  });

  it('draws no sum where the gateway gives none, and says so', async () => {
    const lines = await basisOf({ unreported: 30, sums: null });
    expect(lines).toContain(
      'Ingen rapporterad frånvaro. 30 av 40 lektioner är inte rapporterade. Ingen summa visas, eftersom för många lektioner inte är rapporterade.',
    );
    for (const label of ['Giltig frånvaro', 'Ogiltig frånvaro', 'Sena ankomster']) expect(lines).not.toContain(label);
  });

  it('draws the sums it is given', async () => {
    const lines = await basisOf({ sums: { excusedMinutes: 90, unexcusedMinutes: 45, lateCount: 2 } });
    expect(lines).toEqual(expect.arrayContaining(['Giltig frånvaro', '90 min', 'Ogiltig frånvaro', '45 min', 'Sena ankomster', '2']));
  });

  it('says one lesson, and none, in words of their own', async () => {
    expect(await basisOf({ lessons: 1, unreported: 1, sums: null })).toContain(
      'Ingen rapporterad frånvaro. Lektionen är inte rapporterad. Ingen summa visas, eftersom för många lektioner inte är rapporterade.',
    );
    expect(await basisOf({ lessons: 1 })).toContain('Ingen rapporterad frånvaro. Lektionen är rapporterad.');
    expect(await basisOf({ lessons: 0, sums: null })).toContain('Inga lektioner att räkna än.');
  });
});

describe('the lessons', () => {
  it('writes every mark and cover in words, opens the newest month and keeps the older closed until asked', async () => {
    const lesson = (start: string, subject: string, mark: string, cover: string | null) => ({ start, end: '23:00', subject, mark, cover });
    attendance.mockResolvedValue(
      shared([
        month({
          days: [
            {
              date: '2026-10-14',
              sums: { excusedMinutes: 45, unexcusedMinutes: 0, lateCount: 0 },
              lessons: [
                lesson('08:00', 'Matematik', 'ABSENT', null),
                lesson('09:00', 'Svenska', 'EXCUSED', 'REPORTED'),
                lesson('10:00', 'Engelska', 'LATE', null),
                lesson('11:00', 'Slöjd', 'NOT_REPORTED', 'LEAVE'),
                lesson('12:00', 'Idrott', 'NOT_REPORTED_YET', null),
              ] as never,
            },
          ],
        }),
        month({ month: '2026-09', days: [{ date: '2026-09-02', sums: null, lessons: [lesson('08:00', 'Musik', 'ABSENT', null)] as never }] }),
      ]),
    );
    const tree = await render();
    expect(texts(tree)).toEqual(
      expect.arrayContaining([
        'Oktober 2026',
        'Onsdag 14 oktober',
        'Giltig 45 min, ogiltig 0 min',
        '08:00–23:00',
        'Ogiltig frånvaro',
        'Giltig frånvaro',
        'Anmäld',
        'Sen ankomst',
        'Inte rapporterad',
        'Beviljad ledighet',
        'Inte rapporterad än',
        'September 2026',
      ]),
    );
    expect(texts(tree)).not.toContain('Musik');
    expect(texts(tree)).toContain('Dölj lektionerna i oktober 2026');
    await press(tree, 'Visa lektionerna i september 2026');
    expect(texts(tree)).toContain('Musik');
    expect(texts(tree)).toContain('Dölj lektionerna i september 2026');
    await act(async () => tree.unmount());
  });
});

describe('nothing kept from before', () => {
  it('drops the answer when the screen is left, and asks again when it is back', async () => {
    const tree = await render();
    expect(texts(tree)).toContain('Oktober 2026');
    await act(async () => (mockFocus.blur as () => void)());
    expect(texts(tree)).not.toContain('Oktober 2026');
    attendance.mockResolvedValue({ state: 'NOT_SHARED' });
    await act(async () => {
      mockFocus.blur = mockFocus.effect!();
    });
    expect(attendance).toHaveBeenCalledTimes(2);
    expect(texts(tree)).toContain('Skolan visar inte närvaron här');
    await act(async () => tree.unmount());
  });

  it('asks again when the app comes to the foreground, and only then', async () => {
    const tree = await render();
    await act(async () => appState!('background'));
    expect(attendance).toHaveBeenCalledTimes(1);
    await act(async () => appState!('active'));
    expect(attendance).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
    expect(appState).toBeNull();
  });

  it('shows a failure and nothing of the last answer when the new ask fails, and tries again on request', async () => {
    const tree = await render();
    attendance.mockRejectedValueOnce(new Error('offline'));
    await act(async () => appState!('active'));
    expect(texts(tree)).toEqual(expect.arrayContaining(['Närvaron kunde inte hämtas', 'Ingenting visas förrän den har hämtats.']));
    expect(texts(tree)).not.toContain('Oktober 2026');
    await press(tree, 'Försök igen');
    expect(texts(tree)).toContain('Oktober 2026');
    await act(async () => tree.unmount());
  });

  it('does not let a slower, older answer take the place of a newer one', async () => {
    let late!: (answer: ChildAttendance) => void;
    attendance.mockImplementationOnce(() => new Promise<ChildAttendance>((resolve) => (late = resolve)));
    const tree = await render();
    attendance.mockResolvedValue({ state: 'NOT_SHARED' });
    await act(async () => appState!('active'));
    await act(async () => late(shared([month()])));
    expect(texts(tree)).toContain('Skolan visar inte närvaron här');
    expect(texts(tree)).not.toContain('Oktober 2026');
    await act(async () => tree.unmount());
  });
});

describe('the child', () => {
  it('is the one asked for; a tap on another sends the screen there, where the chips stay and nothing of the first is left', async () => {
    children.mockResolvedValue([ELLA, LIAM]);
    const tree = await render();
    expect(attendance).toHaveBeenLastCalledWith('c1');
    await press(tree, 'Liam');
    expect(mockRouter.setParams).toHaveBeenCalledWith({ studentId: 'c2' });
    mockParams = { studentId: 'c2' };
    // Held at the first read: what stands while the answer is on its way is what the screen already had.
    let arrive!: (rows: ChildRow[]) => void;
    children.mockImplementation(() => new Promise<ChildRow[]>((resolve) => (arrive = resolve)));
    attendance.mockImplementation(() => new Promise(() => undefined));
    await act(async () => tree.update(<ChildAttendanceScreen />));
    expect(texts(tree)).toEqual(expect.arrayContaining(['Liam Svensson', 'Ella', 'Liam']));
    expect(texts(tree)).not.toContain('Ella Svensson');
    expect(texts(tree)).not.toContain('Oktober 2026');
    await act(async () => arrive([ELLA, LIAM]));
    expect(attendance).toHaveBeenLastCalledWith('c2');
    expect(texts(tree)).not.toContain('Oktober 2026');
    await act(async () => tree.unmount());
  });

  it('is the first one when the one asked for is no longer linked, with the name over the answer', async () => {
    mockParams = { studentId: 'gone' };
    children.mockResolvedValue([LIAM]);
    const tree = await render();
    expect(attendance).toHaveBeenCalledWith('c2');
    expect(texts(tree)).toContain('Liam Svensson');
    await act(async () => tree.unmount());
  });

  it('has a way back to Barn', async () => {
    const tree = await render();
    await press(tree, 'Tillbaka');
    expect(mockRouter.navigate).toHaveBeenCalledWith('/(guardian)/children');
    await act(async () => tree.unmount());
  });
});

describe('the link on Barn', () => {
  it('opens the chosen child’s attendance', async () => {
    children.mockResolvedValue([ELLA, LIAM]);
    const tree = await render(GuardianHomeScreen);
    await press(tree, 'Närvaro för Ella');
    expect(mockRouter.push).toHaveBeenLastCalledWith({ pathname: '/(guardian)/attendance', params: { studentId: 'c1' } });
    await press(tree, 'Liam');
    await press(tree, 'Närvaro för Liam');
    expect(mockRouter.push).toHaveBeenLastCalledWith({ pathname: '/(guardian)/attendance', params: { studentId: 'c2' } });
    await act(async () => tree.unmount());
  });

  it('is there for a child of age too, where the screen says why, and not for one who has left', async () => {
    children.mockResolvedValue([{ ...ELLA, ofAge: true }]);
    let tree = await render(GuardianHomeScreen);
    expect(texts(tree)).toContain('Närvaro för Ella');
    await act(async () => tree.unmount());
    children.mockResolvedValue([{ ...ELLA, isActive: false }]);
    tree = await render(GuardianHomeScreen);
    expect(texts(tree).join(' ')).not.toContain('Närvaro för');
    await act(async () => tree.unmount());
  });
});

describe('what an overlap or a change of child must not do', () => {
  const lesson = { start: '08:00', end: '08:45', subject: 'Musik', mark: 'ABSENT' as const, cover: null };
  const september = month({ month: '2026-09', days: [{ date: '2026-09-02', sums: null, lessons: [lesson] }] });
  const never = (): Promise<never> => new Promise<never>(() => undefined);

  it('asks for nobody’s attendance when an older child list comes late', async () => {
    let late!: (rows: ChildRow[]) => void;
    children.mockImplementationOnce(() => new Promise<ChildRow[]>((resolve) => (late = resolve)));
    const tree = await render();
    await act(async () => appState!('active'));
    await act(async () => late([LIAM]));
    expect(attendance.mock.calls).toEqual([['c1']]);
    expect(texts(tree)).toContain('Ella Svensson');
    await act(async () => tree.unmount());
  });

  it('draws nothing of a child whose link is gone under the next child’s name, while the next answer is on its way', async () => {
    children.mockResolvedValue([ELLA, LIAM]);
    const tree = await render();
    children.mockResolvedValue([LIAM]);
    attendance.mockImplementation(never);
    await act(async () => appState!('active'));
    expect(texts(tree)).toContain('Liam Svensson');
    expect(texts(tree)).not.toContain('Oktober 2026');
    await act(async () => tree.unmount());
  });

  it('keeps no answer that comes after the screen is left', async () => {
    let late!: (answer: ChildAttendance) => void;
    attendance.mockImplementationOnce(() => new Promise<ChildAttendance>((resolve) => (late = resolve)));
    const tree = await render();
    await act(async () => (mockFocus.blur as () => void)());
    await act(async () => late(shared([month()])));
    expect(texts(tree)).not.toContain('Oktober 2026');
    await act(async () => tree.unmount());
  });

  it('does not open a month for the next child because it was opened for the last', async () => {
    children.mockResolvedValue([ELLA, LIAM]);
    attendance.mockResolvedValue(shared([month(), september]));
    const tree = await render();
    await press(tree, 'Visa lektionerna i september 2026');
    mockParams = { studentId: 'c2' };
    await act(async () => tree.update(<ChildAttendanceScreen />));
    await act(async () => undefined);
    expect(texts(tree)).toContain('Liam Svensson');
    expect(texts(tree)).not.toContain('Musik');
    await act(async () => tree.unmount());
  });

  it('names the chosen child, not the first, in the sentence about them, and says which chip is chosen', async () => {
    mockParams = { studentId: 'c2' };
    children.mockResolvedValue([ELLA, LIAM]);
    attendance.mockResolvedValue({ state: 'OF_AGE' });
    const tree = await render();
    expect(texts(tree)).toContain('Liam är myndig');
    const selected = (name: string): boolean => {
      const label = tree.root.find((n) => (n.type as unknown) === 'Text' && n.children.join('') === name);
      return ancestors(label).find((n) => n.props.accessibilityState !== undefined)?.props.accessibilityState.selected;
    };
    expect([selected('Ella'), selected('Liam')]).toEqual([false, true]);
    await act(async () => tree.unmount());
  });

  it('asks nothing when the app is only inactive, and asks when pulled', async () => {
    const tree = await render();
    await act(async () => appState!('inactive'));
    expect(attendance).toHaveBeenCalledTimes(1);
    await act(async () => {
      await tree.root.findByType(RefreshControl).props.onRefresh();
    });
    expect(attendance).toHaveBeenCalledTimes(2);
    await act(async () => tree.unmount());
  });

  it('offers no lessons where there are none to list, and reads a lesson as one thing', async () => {
    attendance.mockResolvedValue(shared([month()]));
    let tree = await render();
    expect(texts(tree).join(' ')).not.toContain('lektionerna i oktober');
    await act(async () => tree.unmount());
    attendance.mockResolvedValue(shared([month({ days: [{ date: '2026-10-14', sums: null, lessons: [lesson] }] })]));
    tree = await render();
    const subject = tree.root.find((n) => (n.type as unknown) === 'Text' && n.children.join('') === 'Musik');
    expect(ancestors(subject).find((n) => (n.type as unknown) === 'View')!.props.accessible).toBe(true);
    await act(async () => tree.unmount());
  });
});

describe('what the screen holds and says while the app is away, a fetch is on its way or has failed', () => {
  const never = (): Promise<never> => new Promise<never>(() => undefined);
  const spinner = (tree: Tree): string | undefined => tree.root.findAllByType(ActivityIndicator)[0]?.props.accessibilityLabel;

  it('drops the answer when the app goes to the background, keeps none that comes then, and asks again when it is back', async () => {
    attendance.mockResolvedValue(shared([month()]));
    const tree = await render();
    expect(texts(tree)).toContain('Oktober 2026');
    let late!: (answer: ChildAttendance) => void;
    attendance.mockImplementationOnce(() => new Promise<ChildAttendance>((resolve) => (late = resolve)));
    await act(async () => appState!('active'));
    await act(async () => appState!('background'));
    expect(texts(tree)).not.toContain('Oktober 2026');
    expect(spinner(tree)).toBe('Hämtar närvaron');
    await act(async () => late(shared([month()])));
    expect(texts(tree)).not.toContain('Oktober 2026');
    await act(async () => appState!('active'));
    expect(attendance).toHaveBeenCalledTimes(3);
    expect(texts(tree)).toContain('Oktober 2026');
    await act(async () => tree.unmount());
  });

  it('gives a child the list does not have yet no other child’s name, while it is fetched and when that fails', async () => {
    const tree = await render();
    let fail!: (error: Error) => void;
    children.mockImplementationOnce(() => new Promise<ChildRow[]>((_, reject) => (fail = reject)));
    mockParams = { studentId: 'c2' };
    await act(async () => tree.update(<ChildAttendanceScreen />));
    expect(texts(tree).join(' ')).not.toContain('Ella');
    expect(spinner(tree)).toBe('Hämtar närvaron');
    await act(async () => fail(new Error('offline')));
    expect(texts(tree).join(' ')).not.toContain('Ella');
    expect(texts(tree)).toContain('Närvaron kunde inte hämtas');
    await act(async () => tree.unmount());
  });

  it('shows the spinner when asked to try again, in place of the failure', async () => {
    attendance.mockRejectedValueOnce(new Error('offline'));
    const tree = await render();
    expect(texts(tree)).toContain('Närvaron kunde inte hämtas');
    attendance.mockImplementation(never);
    await press(tree, 'Försök igen');
    expect(spinner(tree)).toBe('Hämtar närvaron');
    expect(texts(tree)).not.toContain('Närvaron kunde inte hämtas');
    expect(texts(tree)).not.toContain('Försök igen');
    await act(async () => tree.unmount());
  });

  it('says the failure to a screen reader, each time it comes', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    attendance.mockRejectedValue(new Error('offline'));
    const tree = await render();
    const title = tree.root.find((n) => (n.type as unknown) === 'Text' && n.children.join('') === 'Närvaron kunde inte hämtas');
    expect(title.props.accessibilityRole).toBe('alert');
    expect(ancestors(title).some((n) => n.props.accessibilityLiveRegion === 'polite')).toBe(true);
    const said = 'Närvaron kunde inte hämtas. Ingenting visas förrän den har hämtats.';
    expect(announce.mock.calls).toEqual([[said]]);
    // The new answer fails later, as over a network: the spinner is drawn in between.
    let fail!: (error: Error) => void;
    attendance.mockImplementationOnce(() => new Promise<ChildAttendance>((_, reject) => (fail = reject)));
    await press(tree, 'Försök igen');
    await act(async () => fail(new Error('offline')));
    expect(announce.mock.calls).toEqual([[said], [said]]);
    await act(async () => tree.unmount());
    announce.mockRestore();
  });

  it('names two children with the same first name in full on their chips, and only them', async () => {
    const other: ChildRow = { linkId: 'k3', id: 'c3', firstName: 'Ella', lastName: 'Berg', isActive: true };
    children.mockResolvedValue([ELLA, LIAM, other]);
    const tree = await render();
    const chips = tree.root
      .findAll((n) => (n.type as unknown) === 'Text')
      .filter((n) => ancestors(n).some((one) => one.props.accessibilityState?.selected !== undefined))
      .map((n) => n.children.join(''));
    expect(chips).toEqual(['Ella Svensson', 'Liam', 'Ella Berg']);
    await act(async () => tree.unmount());
  });

  it('heads the screen with the class too, where two children have the same first and last name', async () => {
    children.mockResolvedValue([{ ...ELLA, className: '7B' }, { ...ELLA, linkId: 'k3', id: 'c3', className: '8A' }]);
    const tree = await render();
    expect(texts(tree).filter((line) => line === 'Ella Svensson, 7B')).toHaveLength(2);
    expect(texts(tree)).not.toContain('Ella Svensson');
    await act(async () => tree.unmount());
  });

  it('says the whole name in the answer too, where two children have the same first name', async () => {
    children.mockResolvedValue([ELLA, { linkId: 'k3', id: 'c3', firstName: 'Ella', lastName: 'Berg', isActive: true }]);
    attendance.mockResolvedValue({ state: 'NOT_SHARED' });
    const tree = await render();
    expect(texts(tree)).toContain('Kontakta skolan om du vill veta hur det har sett ut för Ella Svensson.');
    await act(async () => tree.unmount());
  });

  it('names them in full on Barn too, on the chips and on the link to the chosen child’s attendance', async () => {
    const other: ChildRow = { linkId: 'k3', id: 'c3', firstName: 'Ella', lastName: 'Berg', isActive: true };
    children.mockResolvedValue([ELLA, LIAM, other]);
    const tree = await render(GuardianHomeScreen);
    expect(texts(tree)).toEqual(expect.arrayContaining(['Ella Svensson', 'Liam', 'Ella Berg', 'Närvaro för Ella Svensson']));
    expect(texts(tree)).not.toContain('Närvaro för Ella');
    await act(async () => tree.unmount());
  });
});
