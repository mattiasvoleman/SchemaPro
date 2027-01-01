/**
 * Jag är sjuk, rendered whole with the gateway's calls replaced.
 *
 * What is pinned is what a teacher sees and what the screen asks of the
 * gateway: the form only where the school lets a teacher report, "Sjukdom"
 * standing chosen, today as the day, one request however many taps, nothing
 * sent without a network, a receipt that names the period and never says that
 * somebody has been told, and the list below with its two changes.
 *
 * Under TZ=UTC.
 */
import React from 'react';
import { AccessibilityInfo, Alert, Platform, ScrollView } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { DateButton } from '../../components/DateButton';
import { TimeButton } from '../../components/TimeButton';
import { translatorFor } from '../../i18n';
import type { AbsenceReason, OwnAbsence } from '../../services/ownAbsence';

let mockRole = 'TEACHER';
let mockConnected = true;
const mockNavigate = jest.fn();
/** The tab the screen sits on: left and come back to, as the navigator does. */
const mockTab = { leave: (): void => undefined, come: (): void => undefined };

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: mockNavigate }),
  // As a focused tab: the effect runs on mount, and its cleanup on leaving.
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(() => {
      let cleanup = effect();
      mockTab.leave = () => {
        if (cleanup) cleanup();
        cleanup = undefined;
      };
      mockTab.come = () => {
        cleanup = effect();
      };
      return () => {
        if (cleanup) cleanup();
      };
    }, [effect]);
  },
}));
jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ authState: { isAuthenticated: true, teacherId: 'u1', role: mockRole, teaches: true }, isLoading: false }),
}));
jest.mock('../../context/NetworkContext', () => ({
  useNetwork: () => ({ networkState: { isConnected: mockConnected, isInternetReachable: mockConnected } }),
}));
jest.mock('../../context/LocaleContext', () => {
  // One object, built in the factory: a new t per render would reload the screen without end.
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../services/ownAbsence', () => ({
  // The rules and the wording are the real ones: the screen's use of them is under test.
  ...jest.requireActual('../../services/ownAbsence'),
  fetchSelfReport: jest.fn(),
  fetchReasons: jest.fn(),
  fetchOwnAbsences: jest.fn(),
  sendReport: jest.fn(),
  sendEnd: jest.fn(),
  sendWithdraw: jest.fn(),
}));

import { fetchOwnAbsences, fetchReasons, fetchSelfReport, sendEnd, sendReport, sendWithdraw } from '../../services/ownAbsence';
import { OwnAbsenceScreen } from './OwnAbsenceScreen';

type Tree = TestRenderer.ReactTestRenderer;
type Instance = TestRenderer.ReactTestInstance;

const sv = translatorFor('sv');
const NOW = new Date('2026-10-14T06:32:00.000Z');

const reason = (id: string, builtin: string, sortOrder: number): AbsenceReason => ({ id, builtin, label: null, sortOrder, archived: false });
const REASONS = [reason('r-child', 'CHILD_CARE', 20), reason('r-sick', 'SICK', 10)];

const absence = (over: Partial<OwnAbsence> = {}): OwnAbsence => ({
  id: 'a1',
  startsAt: '2026-10-14T00:00:00.000Z',
  endsAt: '2026-10-17T00:00:00.000Z',
  reasonId: 'r-sick',
  status: 'ACTIVE',
  phase: 'ONGOING',
  createdAt: '2026-10-14T06:00:00.000Z',
  counts: { covered: 0, cancelled: 0, handled: 0 },
  ...over,
});
const PERIOD = 'onsdag 14 oktober – fredag 16 oktober';

const isHostOf = (node: Instance, name: string): boolean => (node.type as unknown) === name;
const textOf = (node: Instance): string => [node.props.children].flat(Infinity).join('');
const texts = (tree: Tree): string[] => tree.root.findAll((n) => isHostOf(n, 'Text')).map(textOf);
const hasText = (tree: Tree, text: string): boolean => texts(tree).includes(text);

/** What a finger presses where the text `label` is: the nearest holder of an onPress. */
function pressable(tree: Tree, label: string): Instance {
  const found = tree.root.findAll((n) => isHostOf(n, 'Text') && textOf(n) === label);
  if (found.length !== 1) throw new Error(`expected one "${label}", found ${found.length}`);
  for (let at: Instance | null = found[0]!; at; at = at.parent) {
    if (typeof at.props.onPress === 'function') return at;
  }
  throw new Error(`nothing to press holds "${label}"`);
}

/** The chips by their words and whether each stands chosen. */
const chosen = (tree: Tree, label: string): boolean => Boolean((pressable(tree, label).props.accessibilityState as { selected?: boolean }).selected);

async function settle(): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
}

async function press(node: Instance): Promise<void> {
  await act(async () => {
    node.props.onPress();
  });
  await settle();
}

const trees: Tree[] = [];
async function render(): Promise<Tree> {
  let tree!: Tree;
  await act(async () => {
    tree = TestRenderer.create(<OwnAbsenceScreen />);
  });
  await settle();
  trees.push(tree);
  return tree;
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  mockRole = 'TEACHER';
  mockConnected = true;
  jest.mocked(fetchSelfReport).mockResolvedValue(true);
  jest.mocked(fetchReasons).mockResolvedValue(REASONS);
  jest.mocked(fetchOwnAbsences).mockResolvedValue([]);
  jest.mocked(sendReport).mockResolvedValue({ kind: 'REGISTERED' });
  jest.mocked(sendEnd).mockResolvedValue({ kind: 'DONE' });
  jest.mocked(sendWithdraw).mockResolvedValue({ kind: 'DONE' });
});

afterEach(async () => {
  for (const tree of trees.splice(0)) await act(async () => tree.unmount());
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const SEND = sv('absence.send');

describe('the form', () => {
  it('stands on today, a whole day and the illness, and sends exactly that', async () => {
    const tree = await render();
    expect(chosen(tree, 'Sjukdom')).toBe(true);
    expect(chosen(tree, sv('absence.wholeDay'))).toBe(true);
    expect(tree.root.findAllByType(DateButton).map((d) => [d.props.label, d.props.value, d.props.min])).toEqual([
      [sv('absence.from'), '2026-10-14', '2026-10-14'],
      [sv('absence.to'), '2026-10-14', '2026-10-14'],
    ]);
    await press(pressable(tree, SEND));
    expect(sendReport).toHaveBeenCalledWith({ userId: 'u1', from: '2026-10-14', to: '2026-10-14', startTime: null, endTime: null, reasonId: 'r-sick' });
    expect(hasText(tree, 'Anmälan är registrerad: onsdag 14 oktober.')).toBe(true);
    // The receipt claims nothing about who has heard of it.
    expect(texts(tree).filter((text) => /fått|meddela|Skolledningen har/.test(text))).toEqual([]);
    expect(fetchOwnAbsences).toHaveBeenCalledTimes(2);
  });

  it('sends no reason when none is chosen, and the times of a part of a day', async () => {
    const tree = await render();
    await press(pressable(tree, sv('absence.noReason')));
    await press(pressable(tree, sv('absence.partDay')));
    await press(pressable(tree, sv('absence.endsDuring')));
    await act(async () => tree.root.findAllByType(TimeButton)[0]!.props.onChange('10:00'));
    await press(pressable(tree, SEND));
    expect(sendReport).toHaveBeenCalledWith({ userId: 'u1', from: '2026-10-14', to: '2026-10-14', startTime: '10:00', endTime: '12:00', reasonId: null });
  });

  it('asks for a time, and for an end after the start, before it sends a part of a day', async () => {
    const tree = await render();
    await press(pressable(tree, sv('absence.partDay')));
    await press(pressable(tree, sv('absence.startsDuring')));
    await press(pressable(tree, SEND));
    expect(hasText(tree, sv('absence.needTime'))).toBe(true);
    await press(pressable(tree, sv('absence.startsDuring')));
    await press(pressable(tree, sv('absence.endsDuring')));
    await act(async () => tree.root.findAllByType(TimeButton)[1]!.props.onChange('07:00'));
    await press(pressable(tree, SEND));
    expect(sendReport).not.toHaveBeenCalled();
  });

  it('sends one request however many taps', async () => {
    let answer!: (value: { kind: 'REGISTERED' }) => void;
    jest.mocked(sendReport).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const tree = await render();
    const button = pressable(tree, SEND);
    await act(async () => {
      button.props.onPress();
      button.props.onPress();
    });
    expect(sendReport).toHaveBeenCalledTimes(1);
    await act(async () => answer({ kind: 'REGISTERED' }));
    await settle();
  });

  it('sends nothing without a network, and says to call the school', async () => {
    const tree = await render();
    mockConnected = false;
    await act(async () => tree.update(<OwnAbsenceScreen />));
    await press(pressable(tree, SEND));
    expect(sendReport).not.toHaveBeenCalled();
    expect(hasText(tree, sv('absence.offline'))).toBe(true);
  });

  it.each([
    [{ kind: 'UNKNOWN' }, sv('absence.unknown')],
    [{ kind: 'NOT_REGISTERED' }, sv('absence.notRegistered')],
    [{ kind: 'REFUSED', message: 'absence.refused' }, sv('absence.refused')],
  ] as const)('says what became of it (%j)', async (outcome, sentence) => {
    jest.mocked(sendReport).mockResolvedValue(outcome);
    const tree = await render();
    await press(pressable(tree, SEND));
    expect(hasText(tree, sentence)).toBe(true);
  });

  it('says that the period is reported already, and that it can be withdrawn where it can', async () => {
    jest.mocked(fetchOwnAbsences).mockResolvedValue([absence()]);
    jest.mocked(sendReport).mockResolvedValue({
      kind: 'ALREADY',
      otherId: 'a1',
      fields: { from: '2026-10-14', to: '2026-10-16', startTime: null, endTime: null },
    });
    const tree = await render();
    await press(pressable(tree, SEND));
    expect(hasText(tree, `${sv('absence.already', { period: PERIOD })} ${sv('absence.alreadyBelow')} ${sv('absence.alreadyWithdraw')}`)).toBe(true);
  });

  it('does not say that a report is listed below when it is not, nor offer what cannot be done', async () => {
    jest.mocked(sendReport).mockResolvedValue({
      kind: 'ALREADY',
      otherId: 'gone',
      fields: { from: '2026-10-14', to: '2026-10-14', startTime: '05:00', endTime: '06:00' },
    });
    const tree = await render();
    await press(pressable(tree, SEND));
    const said = `${sv('absence.already', { period: 'onsdag 14 oktober 05:00–06:00' })} ${sv('absence.alreadyCall')}`;
    expect(hasText(tree, said)).toBe(true);
  });

  it.each([
    [{ kind: 'REGISTERED' }, 'Anmälan är registrerad: onsdag 14 oktober.'],
    [{ kind: 'UNKNOWN' }, sv('absence.unknown')],
    [{ kind: 'NOT_REGISTERED' }, sv('absence.notRegistered')],
  ] as const)('keeps what it said when the read after sending fails (%j)', async (outcome, sentence) => {
    jest.mocked(sendReport).mockResolvedValue(outcome);
    const tree = await render();
    jest.mocked(fetchSelfReport).mockRejectedValue(new Error('down'));
    jest.mocked(fetchOwnAbsences).mockRejectedValue(new Error('down'));
    await press(pressable(tree, SEND));
    expect(hasText(tree, sentence)).toBe(true);
    expect(hasText(tree, sv('absence.loadFailed'))).toBe(false);
  });

  it('tells iOS what it shows', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const told = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const tree = await render();
    await press(pressable(tree, SEND));
    expect(told).toHaveBeenCalledWith('Anmälan är registrerad: onsdag 14 oktober.');
  });
});

describe('a school that does not let teachers report', () => {
  it('says whom to tell, has no form, and offers no change of what is listed', async () => {
    jest.mocked(fetchSelfReport).mockResolvedValue(false);
    jest.mocked(fetchOwnAbsences).mockResolvedValue([absence()]);
    const tree = await render();
    expect(hasText(tree, sv('absence.selfReportOff'))).toBe(true);
    expect(hasText(tree, SEND)).toBe(false);
    expect(hasText(tree, PERIOD)).toBe(true);
    expect(hasText(tree, sv('absence.end'))).toBe(false);
    expect(hasText(tree, sv('absence.withdraw'))).toBe(false);
  });
});

describe('what cannot be read', () => {
  it('has no form without the school’s answer, and says to call', async () => {
    jest.mocked(fetchSelfReport).mockRejectedValue(new Error('down'));
    jest.mocked(fetchOwnAbsences).mockRejectedValue(new Error('down'));
    const tree = await render();
    expect(hasText(tree, sv('absence.loadFailed'))).toBe(true);
    expect(hasText(tree, sv('absence.listFailed'))).toBe(true);
    expect(hasText(tree, SEND)).toBe(false);
  });

  it('tells iOS that it could not be read', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const told = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    jest.mocked(fetchSelfReport).mockRejectedValue(new Error('down'));
    await render();
    expect(told).toHaveBeenCalledWith(sv('absence.loadFailed'));
  });

  it('says there is no connection where there is none', async () => {
    mockConnected = false;
    jest.mocked(fetchSelfReport).mockRejectedValue(new Error('down'));
    const tree = await render();
    expect(hasText(tree, sv('absence.loadOffline'))).toBe(true);
  });
});

describe('the list', () => {
  beforeEach(() => jest.mocked(fetchOwnAbsences).mockResolvedValue([absence()]));

  it('withdraws after asking, and says so', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const tree = await render();
    await press(pressable(tree, sv('absence.withdraw')));
    expect(sendWithdraw).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0]![2]!;
    await act(async () => buttons[1]!.onPress!());
    await settle();
    expect(sendWithdraw).toHaveBeenCalledWith('u1', 'a1', 'absence.withdrawHasDecisions');
    expect(hasText(tree, sv('absence.withdrawn'))).toBe(true);
  });

  it('ends from the moment of asking when the fields are left as they stand', async () => {
    const tree = await render();
    await press(pressable(tree, sv('absence.end')));
    const clock = tree.root.findAllByType(TimeButton).find((t) => t.props.label === sv('absence.endClock'))!;
    expect(clock.props.value).toBe('06:30');
    await press(pressable(tree, sv('absence.endConfirm')));
    const [userId, ended, at, decided] = jest.mocked(sendEnd).mock.calls[0]!;
    expect([userId, ended.id, decided]).toEqual(['u1', 'a1', 'absence.endHasDecisions']);
    // The asking, not the 06:30 the field shows.
    expect(at.getTime()).toBeGreaterThanOrEqual(NOW.getTime());
    expect(hasText(tree, sv('absence.ended'))).toBe(true);
  });

  it('ends from a chosen time, and refuses one after the absence is over', async () => {
    const tree = await render();
    await press(pressable(tree, sv('absence.end')));
    const day = () => tree.root.findAllByType(DateButton).find((d) => d.props.label === sv('absence.endDay'))!;
    expect(day().props.max).toBe('2026-10-16');
    await act(async () => day().props.onChange('2026-10-15'));
    await press(pressable(tree, sv('absence.endConfirm')));
    expect(jest.mocked(sendEnd).mock.calls[0]![2].toISOString()).toBe('2026-10-15T06:30:00.000Z');

    jest.mocked(sendEnd).mockClear();
    jest.mocked(fetchOwnAbsences).mockResolvedValue([absence({ endsAt: '2026-10-14T06:00:00.000Z' })]);
    const past = await render();
    await press(pressable(past, sv('absence.end')));
    await press(pressable(past, sv('absence.endConfirm')));
    expect(sendEnd).not.toHaveBeenCalled();
    expect(hasText(past, sv('absence.endAfter'))).toBe(true);
  });

  it('words a decision that stands for an administrator as theirs to undo', async () => {
    mockRole = 'SCHOOL_ADMIN';
    jest.mocked(sendEnd).mockResolvedValue({ kind: 'REFUSED', message: 'absence.adminHasDecisions' });
    const tree = await render();
    await press(pressable(tree, sv('absence.end')));
    await press(pressable(tree, sv('absence.endConfirm')));
    expect(jest.mocked(sendEnd).mock.calls[0]![3]).toBe('absence.adminHasDecisions');
    expect(hasText(tree, sv('absence.adminHasDecisions'))).toBe(true);
  });

  it('goes back to the schedule', async () => {
    const tree = await render();
    await press(pressable(tree, '‹ Schema'));
    expect(mockNavigate).toHaveBeenCalledWith('/(app)/schedule');
  });
});

/** Pulls the screen down, as a finger does. */
async function refresh(tree: Tree): Promise<void> {
  await act(async () => {
    tree.root.findByType(ScrollView).props.refreshControl.props.onRefresh();
  });
  await settle();
}

const startClock = (tree: Tree): string => tree.root.findAllByType(TimeButton)[0]!.props.value as string;

describe('the start of a part of a day', () => {
  it.each([
    ['2026-10-14T13:07:00.000Z', '13:05'],
    ['2026-10-14T08:07:00.000Z', '08:05'],
    ['2026-10-14T08:03:00.000Z', '08:00'],
    ['2026-10-14T06:32:00.000Z', '08:00'],
  ])('is at %s %s, and that is what is sent', async (now, clock) => {
    jest.setSystemTime(new Date(now));
    const tree = await render();
    await press(pressable(tree, sv('absence.partDay')));
    expect(startClock(tree)).toBe(clock);
    await press(pressable(tree, SEND));
    expect(sendReport).toHaveBeenCalledWith(expect.objectContaining({ startTime: clock, endTime: null }));
  });

  it('is the morning for a day that is not today, and is kept where it was chosen', async () => {
    jest.setSystemTime(new Date('2026-10-14T13:07:00.000Z'));
    const tree = await render();
    await press(pressable(tree, sv('absence.partDay')));
    await act(async () => tree.root.findAllByType(DateButton)[0]!.props.onChange('2026-10-15'));
    expect(startClock(tree)).toBe('08:00');
    await act(async () => tree.root.findAllByType(TimeButton)[0]!.props.onChange('10:00'));
    await act(async () => tree.root.findAllByType(DateButton)[0]!.props.onChange('2026-10-14'));
    expect(startClock(tree)).toBe('10:00');
  });
});

describe('the end of a part of a day', () => {
  const endClock = (tree: Tree): string => tree.root.findAllByType(TimeButton)[1]!.props.value as string;

  it.each([
    ['2026-10-14T06:32:00.000Z', '08:00', '12:00'],
    ['2026-10-14T10:30:00.000Z', '10:30', '12:00'],
    ['2026-10-14T13:07:00.000Z', '13:05', '14:05'],
    ['2026-10-14T23:31:00.000Z', '23:30', '23:55'],
    // No step of five is after the last one.
    ['2026-10-14T23:56:00.000Z', '23:55', '23:59'],
  ])('asked for at %s, after a start at %s, is offered at %s', async (now, start, end) => {
    jest.setSystemTime(new Date(now));
    const tree = await render();
    await press(pressable(tree, sv('absence.partDay')));
    await press(pressable(tree, sv('absence.endsDuring')));
    expect([startClock(tree), endClock(tree)]).toEqual([start, end]);
    await press(pressable(tree, SEND));
    expect(sendReport).toHaveBeenCalledWith(expect.objectContaining({ startTime: start, endTime: end }));
  });

  it('follows the start until it is chosen, and is noon where the last day is another', async () => {
    const tree = await render();
    await press(pressable(tree, sv('absence.partDay')));
    await press(pressable(tree, sv('absence.endsDuring')));
    await act(async () => tree.root.findAllByType(TimeButton)[0]!.props.onChange('14:00'));
    expect(endClock(tree)).toBe('15:00');
    await act(async () => tree.root.findAllByType(DateButton)[1]!.props.onChange('2026-10-15'));
    expect(endClock(tree)).toBe('12:00');
    await act(async () => tree.root.findAllByType(TimeButton)[1]!.props.onChange('16:00'));
    await act(async () => tree.root.findAllByType(TimeButton)[0]!.props.onChange('17:00'));
    expect(endClock(tree)).toBe('16:00');
  });
});

describe('a read that does not get through', () => {
  it('is said after a pull, and leaves the form and what it says', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    const told = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const tree = await render();
    await press(pressable(tree, SEND));
    jest.mocked(fetchSelfReport).mockRejectedValue(new Error('down'));
    await refresh(tree);
    expect(hasText(tree, sv('absence.refreshFailed'))).toBe(true);
    expect(told).toHaveBeenCalledWith(sv('absence.refreshFailed'));
    expect(hasText(tree, SEND)).toBe(true);
    expect(hasText(tree, 'Anmälan är registrerad: onsdag 14 oktober.')).toBe(true);

    jest.mocked(fetchSelfReport).mockResolvedValue(true);
    await refresh(tree);
    expect(hasText(tree, sv('absence.refreshFailed'))).toBe(false);
  });

  it('is read again when the network comes back', async () => {
    mockConnected = false;
    jest.mocked(fetchSelfReport).mockRejectedValue(new Error('down'));
    const tree = await render();
    expect(hasText(tree, sv('absence.loadOffline'))).toBe(true);
    mockConnected = true;
    jest.mocked(fetchSelfReport).mockResolvedValue(true);
    await act(async () => tree.update(<OwnAbsenceScreen />));
    await settle();
    expect(hasText(tree, sv('absence.loadOffline'))).toBe(false);
    expect(hasText(tree, SEND)).toBe(true);
  });

  it('never replaces a newer one with an older answer', async () => {
    const tree = await render();
    let late!: (value: OwnAbsence[]) => void;
    jest.mocked(fetchOwnAbsences).mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    await refresh(tree);
    jest.mocked(fetchOwnAbsences).mockResolvedValue([absence()]);
    await refresh(tree);
    await act(async () => late([]));
    await settle();
    expect(hasText(tree, PERIOD)).toBe(true);
  });
});

describe('leaving the screen', () => {
  it('forgets what was said of the visit', async () => {
    const tree = await render();
    await press(pressable(tree, SEND));
    await act(async () => mockTab.leave());
    await act(async () => mockTab.come());
    await settle();
    expect(hasText(tree, 'Anmälan är registrerad: onsdag 14 oktober.')).toBe(false);
  });

  it('keeps what is answered while the screen is away, for the way back', async () => {
    let answer!: (value: { kind: 'REGISTERED' }) => void;
    jest.mocked(sendReport).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const tree = await render();
    await press(pressable(tree, SEND));
    // While it is on its way the button shows a spinner and keeps its name.
    const named = tree.root.findAll((n) => n.props.accessibilityLabel === SEND && typeof n.props.onPress === 'function');
    expect(named.length).toBeGreaterThan(0);
    await act(async () => mockTab.leave());
    await act(async () => answer({ kind: 'REGISTERED' }));
    await settle();
    await act(async () => mockTab.come());
    await settle();
    expect(hasText(tree, 'Anmälan är registrerad: onsdag 14 oktober.')).toBe(true);
  });
});

describe('a change of what is listed', () => {
  beforeEach(() => jest.mocked(fetchOwnAbsences).mockResolvedValue([absence()]));

  it('is not sent without a network', async () => {
    const tree = await render();
    await press(pressable(tree, sv('absence.end')));
    mockConnected = false;
    await act(async () => tree.update(<OwnAbsenceScreen />));
    await press(pressable(tree, sv('absence.endConfirm')));
    expect(sendEnd).not.toHaveBeenCalled();
    expect(hasText(tree, sv('absence.changeOffline'))).toBe(true);
  });

  it('is sent once however many taps', async () => {
    let answer!: (value: { kind: 'DONE' }) => void;
    jest.mocked(sendEnd).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const tree = await render();
    await press(pressable(tree, sv('absence.end')));
    const confirm = pressable(tree, sv('absence.endConfirm'));
    await act(async () => {
      confirm.props.onPress();
      confirm.props.onPress();
    });
    expect(sendEnd).toHaveBeenCalledTimes(1);
    await act(async () => answer({ kind: 'DONE' }));
    await settle();
  });

  it('takes the time that already stands in the box as no change', async () => {
    const tree = await render();
    await press(pressable(tree, sv('absence.end')));
    const clock = () => tree.root.findAllByType(TimeButton).find((t) => t.props.label === sv('absence.endClock'))!;
    await act(async () => clock().props.onChange(clock().props.value));
    await press(pressable(tree, sv('absence.endConfirm')));
    expect(hasText(tree, sv('absence.endPast'))).toBe(false);
    expect(jest.mocked(sendEnd).mock.calls[0]![2].getTime()).toBeGreaterThanOrEqual(NOW.getTime());
  });

  it('does not tell somebody to withdraw what can no longer be withdrawn', async () => {
    jest.mocked(fetchOwnAbsences).mockResolvedValue([absence({ createdAt: '2026-10-13T06:00:00.000Z' })]);
    jest.mocked(sendReport).mockResolvedValue({
      kind: 'ALREADY',
      otherId: 'a1',
      fields: { from: '2026-10-14', to: '2026-10-16', startTime: null, endTime: null },
    });
    const tree = await render();
    await press(pressable(tree, SEND));
    expect(hasText(tree, `${sv('absence.already', { period: PERIOD })} ${sv('absence.alreadyBelow')} ${sv('absence.alreadyCall')}`)).toBe(true);
  });
});
