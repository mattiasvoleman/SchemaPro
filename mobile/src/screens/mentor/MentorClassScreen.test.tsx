import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { AccessibilityInfo, ActivityIndicator, Platform, RefreshControl, Text } from 'react-native';

/** Min mentorsklass: names and classes, and a pupil's numbers only on a press. */

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));
const mockNavigate = jest.fn();
/** What leaving the page runs: the cleanup of the focus effect. */
let mockLeave: (() => void) | void;
/** The page seen again without having been left: the effect run once more. */
let mockAgain: (() => void) | undefined;
jest.mock('expo-router', () => ({
  useRouter: () => ({ navigate: mockNavigate }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(() => {
      mockLeave = effect();
      mockAgain = () => {
        mockLeave = effect();
      };
      return mockLeave;
    }, [effect]);
  },
}));
jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../services/callHome', () => ({ ...jest.requireActual('../../services/callHome'), fetchCallHome: jest.fn(), fetchMentees: jest.fn() }));
jest.mock('../../services/network/deviceOffline', () => ({ noNetwork: jest.fn(async () => false) }));

import { MENTEES_TIMEOUT_MS, MentorClassScreen } from './MentorClassScreen';
import { CallHomeSheet } from '../attendance/CallHomeSheet';
import { ApiError } from '../../services/api';
import { fetchCallHome, fetchMentees, type Mentee } from '../../services/callHome';
import { noNetwork } from '../../services/network/deviceOffline';
import { translatorFor } from '../../i18n';

const sv = translatorFor('sv');
const listed = jest.mocked(fetchMentees);
const numbers = jest.mocked(fetchCallHome);

const ADA: Mentee = { id: 's1', firstName: 'Ada', lastName: 'Ek', className: '7A' };
const BO: Mentee = { id: 's2', firstName: 'Bo', lastName: 'Nord', className: null };

let tree: TestRenderer.ReactTestRenderer | null = null;

async function render(): Promise<void> {
  await act(async () => {
    tree = TestRenderer.create(<MentorClassScreen />);
  });
}

const words = (): string[] => tree!.root.findAllByType(Text).map((text) => [text.props.children].flat(Infinity).join(''));
const pressable = (label: string) => tree!.root.findAll((n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function' && typeof n.type !== 'string');
const call = (name: string) => `${sv('callHome.action')}, ${name}`;
const sheets = () => tree!.root.findAllByType(CallHomeSheet);
const pressWords = async (label: string): Promise<void> => {
  const button = tree!.root.findAll(
    (n) => typeof n.props.onPress === 'function' && typeof n.type !== 'string' && n.findAllByType(Text).some((text) => [text.props.children].flat(Infinity).join('') === label),
  )[0]!;
  await act(async () => button.props.onPress());
};
const pull = async (): Promise<void> => {
  await act(async () => {
    tree!.root.findByType(RefreshControl).props.onRefresh();
  });
};

beforeEach(() => {
  mockNavigate.mockReset();
  listed.mockReset().mockResolvedValue([ADA, BO]);
  numbers.mockReset().mockResolvedValue({ ofAge: false, pupilPhone: null, guardians: [{ id: 'g1', firstName: 'Gun', lastName: 'Ek', phone: '070-000 00 00' }] });
  jest.mocked(noNetwork).mockResolvedValue(false);
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = null;
});

it('lists the pupils by name and class, with no number and none asked for', async () => {
  await render();
  expect(words()).toEqual(expect.arrayContaining([sv('mentorClass.title'), sv('mentorClass.intro'), 'Ada Ek', '7A', 'Bo Nord']));
  expect(words()).not.toContain('070-000 00 00');
  expect(numbers).not.toHaveBeenCalled();
  expect(sheets()).toHaveLength(0);
});

it('reads a name as one with its class, and gives each row a Ring hem of its own', async () => {
  await render();
  expect(tree!.root.findAll((n) => n.props.accessible === true && n.props.accessibilityLabel === 'Ada Ek, 7A').length).toBeGreaterThan(0);
  expect(tree!.root.findAll((n) => n.props.accessible === true && n.props.accessibilityLabel === 'Bo Nord').length).toBeGreaterThan(0);
  expect(pressable(call('Ada Ek')).length).toBeGreaterThan(0);
  expect(pressable(call('Bo Nord')).length).toBeGreaterThan(0);
  // A name is no button: a press meant to scroll fetches no family's numbers.
  expect(tree!.root.findAll((n) => n.props.accessibilityLabel === 'Ada Ek, 7A' && typeof n.props.onPress === 'function')).toHaveLength(0);
});

it('asks for one pupil’s numbers on a press, and asks anew on the next', async () => {
  await render();
  await act(async () => pressable(call('Bo Nord'))[0]!.props.onPress());
  expect(sheets()[0]!.props.pupil).toEqual({ id: 's2', name: 'Bo Nord' });
  expect(numbers.mock.calls.map(([id]) => id)).toEqual(['s2']);
  expect(words()).toContain('070-000 00 00');

  await act(async () => sheets()[0]!.props.onClose());
  expect(sheets()).toHaveLength(0);
  expect(words()).not.toContain('070-000 00 00');

  await act(async () => pressable(call('Bo Nord'))[0]!.props.onPress());
  expect(numbers.mock.calls.map(([id]) => id)).toEqual(['s2', 's2']);
});

it('puts the numbers away when the page is left', async () => {
  await render();
  await act(async () => pressable(call('Ada Ek'))[0]!.props.onPress());
  expect(sheets()).toHaveLength(1);
  await act(async () => {
    mockLeave!();
  });
  expect(sheets()).toHaveLength(0);
  expect(words()).not.toContain('070-000 00 00');
});

it('says when there is nobody', async () => {
  listed.mockResolvedValue([]);
  await render();
  expect(words()).toContain(sv('mentorClass.empty'));
});

it.each([
  ['a gateway that refuses', new ApiError(500, 'no', 'X'), false, 'mentorClass.loadFailed'],
  ['no network', new Error('Network request failed'), true, 'mentorClass.offline'],
  ['a network that answers nothing', new Error('Network request failed'), false, 'mentorClass.loadFailed'],
] as const)('says what %s means, claims no empty class, and reads again on the button', async (_what, error, offline, key) => {
  listed.mockRejectedValueOnce(error);
  jest.mocked(noNetwork).mockResolvedValue(offline);
  await render();
  expect(words()).toContain(sv(key));
  expect(words()).not.toContain(sv('mentorClass.empty'));

  await pressWords(sv('mentorClass.retry'));
  expect(words()).toContain('Ada Ek');
  expect(words()).not.toContain(sv(key));
});

it('gives the question up after its time', async () => {
  jest.useFakeTimers();
  try {
    listed.mockImplementation((signal) => new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted')))));
    await render();
    await act(async () => {
      jest.advanceTimersByTime(MENTEES_TIMEOUT_MS - 1);
    });
    expect(words()).not.toContain(sv('mentorClass.loadFailed'));
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(words()).toContain(sv('mentorClass.loadFailed'));
  } finally {
    jest.useRealTimers();
  }
});

it('reads again on a pull, and keeps the list where that read fails', async () => {
  await render();
  listed.mockResolvedValueOnce([ADA]);
  await pull();
  expect(words()).not.toContain('Bo Nord');

  listed.mockRejectedValueOnce(new ApiError(500, 'no', 'X'));
  await pull();
  expect(words()).toContain('Ada Ek');
  expect(words()).toContain(sv('mentorClass.loadFailed'));
});

/** A read that answers when the test says so. */
function held(): { readonly promise: Promise<readonly Mentee[]>; readonly answer: (pupils: readonly Mentee[]) => void; readonly fail: () => void } {
  let answer!: (pupils: readonly Mentee[]) => void;
  let fail!: () => void;
  const promise = new Promise<readonly Mentee[]>((resolve, reject) => {
    answer = resolve;
    fail = () => reject(new ApiError(500, 'no', 'X'));
  });
  return { promise, answer, fail };
}

const spinners = (): number => tree!.root.findAllByType(ActivityIndicator).length;

it('shows that “Försök igen” was pressed, while it reads', async () => {
  listed.mockRejectedValueOnce(new ApiError(500, 'no', 'X'));
  await render();
  const again = held();
  listed.mockReturnValueOnce(again.promise);
  await pressWords(sv('mentorClass.retry'));
  expect(spinners()).toBeGreaterThan(0);
  expect(words()).not.toContain(sv('mentorClass.loadFailed'));
  await act(async () => again.fail());
  expect(spinners()).toBe(0);
  expect(words()).toContain(sv('mentorClass.loadFailed'));
});

it('shows the read on the list already there as a pull does, when “Försök igen” was pressed', async () => {
  await render();
  listed.mockRejectedValueOnce(new ApiError(500, 'no', 'X'));
  await pull();
  const again = held();
  listed.mockReturnValueOnce(again.promise);
  await pressWords(sv('mentorClass.retry'));
  expect(tree!.root.findByType(RefreshControl).props.refreshing).toBe(true);
  expect(words()).toContain('Ada Ek');
  expect(words()).not.toContain(sv('mentorClass.loadFailed'));
  await act(async () => again.fail());
  expect(tree!.root.findByType(RefreshControl).props.refreshing).toBe(false);
  expect(words()).toContain('Ada Ek');
  expect(words()).toContain(sv('mentorClass.loadFailed'));
});

it.each([
  ['ios', 'tells iOS of each failure, the same one again too', 2],
  ['android', 'leaves Android to its live region', 0],
] as const)('says a failure inside a region that is there before the words, and on %s %s', async (system, _how, told) => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
  const os = jest.replaceProperty(Platform, 'OS', system);
  try {
    const regions = () => tree!.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityLiveRegion === 'polite');
    const heard = () => regions()[0]!.findAllByType(Text).map((text) => [text.props.children].flat(Infinity).join(''));
    await render();
    expect(regions()).toHaveLength(1);
    expect(heard()).toEqual([]);

    listed.mockRejectedValue(new ApiError(500, 'no', 'X'));
    await pull();
    expect(heard()).toContain(sv('mentorClass.loadFailed'));
    const again = held();
    listed.mockReturnValueOnce(again.promise);
    await pressWords(sv('mentorClass.retry'));
    // Emptied while it reads: the same words put back are a change the region reads out.
    expect(heard()).toEqual([]);
    await act(async () => again.fail());
    expect(heard()).toContain(sv('mentorClass.loadFailed'));
    expect(announce.mock.calls).toEqual(Array.from({ length: told }, () => [sv('mentorClass.loadFailed')]));
  } finally {
    os.restore();
    announce.mockRestore();
  }
});

it('lets no older answer replace a newer one, nor say that it failed', async () => {
  await render();
  const older = held();
  const failing = held();
  listed.mockReturnValueOnce(older.promise).mockReturnValueOnce(failing.promise).mockResolvedValueOnce([BO]);
  await pull();
  await pull();
  await pull();
  await act(async () => older.answer([ADA]));
  await act(async () => failing.fail());
  expect(words()).toContain('Bo Nord');
  expect(words()).not.toContain('Ada Ek');
  expect(words()).not.toContain(sv('mentorClass.loadFailed'));
});

it('keeps the spinner until the newest read has answered', async () => {
  const older = held();
  const newer = held();
  listed.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
  await render();
  // The page seen again before the first answer: a second read.
  await act(async () => {
    mockAgain!();
  });
  await act(async () => older.answer([ADA]));
  expect(spinners()).toBeGreaterThan(0);
  expect(words()).not.toContain('Ada Ek');
  await act(async () => newer.answer([BO]));
  expect(words()).toContain('Bo Nord');
});

it('does not say that the reader mentors nobody under a read that failed', async () => {
  listed.mockResolvedValueOnce([]);
  await render();
  listed.mockRejectedValueOnce(new ApiError(500, 'no', 'X'));
  await pull();
  expect(words()).toContain(sv('mentorClass.loadFailed'));
  expect(words()).not.toContain(sv('mentorClass.empty'));
});

it('says no network where the session could not be renewed for want of one', async () => {
  listed.mockRejectedValueOnce(new ApiError(401, 'Not authenticated.', 'NOT_AUTHENTICATED'));
  jest.mocked(noNetwork).mockResolvedValue(true);
  await render();
  expect(words()).toContain(sv('mentorClass.offline'));
});

it('leads back to the schedule', async () => {
  await render();
  await pressWords(`‹ ${sv('mentorClass.back')}`);
  expect(mockNavigate).toHaveBeenCalledWith('/(app)/schedule');
});
