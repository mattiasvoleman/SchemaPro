/**
 * The register's marks: whose they are, what the app fills in and takes back, what an earlier day's lesson may leave
 * unmarked, and the way back to the list of open lessons.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Alert, BackHandler } from 'react-native';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));
const mockNavigate = jest.fn();
/** False as for a screen that is mounted and not the one seen: its focus effects do not run. */
let mockFocused = true;
jest.mock('expo-router', () => {
  const router = { push: jest.fn(), navigate: (...args: unknown[]) => mockNavigate(...args) };
  return {
    useRouter: () => router,
    useFocusEffect: (effect: () => void | (() => void)) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('react').useEffect(() => (mockFocused ? effect() : undefined), [effect]);
    },
  };
});
jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../context/AuthContext', () => {
  const value = { authState: { isAuthenticated: true, teacherId: 'u1', role: 'TEACHER', teaches: false } };
  return { useAuth: () => value };
});

interface MockLesson { id: string; startTime: string; endTime: string; subjectName: string; roomName: string; studentIds: string[] }
const lessonOf = (id: string, studentIds: string[] = ['s1', 's2'], startTime = '2026-10-19T08:10:00Z'): MockLesson => ({
  id,
  startTime,
  endTime: startTime,
  subjectName: 'Matematik',
  roomName: 'B204',
  studentIds,
});
let mockLesson: MockLesson = lessonOf('a');
let mockFromList = false;
jest.mock('../../context/SyncContext', () => {
  const value = {
    syncState: { status: 'connected', lastSyncedAt: null, pendingCount: 0, problem: null },
    get activeLesson() {
      return mockLesson;
    },
    activeLessonFromCache: false,
    get activeLessonFromList() {
      return mockFromList;
    },
    triggerManualSync: jest.fn(async () => undefined),
    refusedLessons: jest.fn(async () => []),
    discardRefused: jest.fn(),
  };
  return { useSync: () => value };
});
jest.mock('../../hooks/useBiometrics', () => ({ useBiometrics: () => ({ authenticate: jest.fn(async () => true), isAuthenticating: false }) }));
const mockEnqueue = jest.fn(async () => undefined);
jest.mock('../../hooks/useOfflineAttendance', () => ({
  useOfflineAttendance: () => ({ enqueue: (...args: unknown[]) => mockEnqueue(...(args as [])), isSubmitting: false }),
}));
jest.mock('../../services/database/localDatabase', () => ({
  getStudentsByIds: jest.fn(async (ids: string[]) =>
    ids.map((id) => ({ id, displayName: id === 's1' ? 'Ada Andersson' : 'Bo Berg', photoUri: null })),
  ),
}));
jest.mock('../../services/registerPrefill', () => ({ fetchPrefill: jest.fn() }));

import { AttendanceScreen } from './AttendanceScreen';
import { fetchPrefill, type Prefill } from '../../services/registerPrefill';
import { translatorFor } from '../../i18n';
import type { AttendanceStatus } from '../../types';

const sv = translatorFor('sv');
const prefill = jest.mocked(fetchPrefill);
const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
const listen = jest.spyOn(BackHandler, 'addEventListener');

const answer = (reported: string[], fill: string[], unread = false): Prefill => ({
  reported: new Set(reported),
  fill,
  stored: new Map(),
  storedUnread: false,
  unread,
});
/** A register that already holds these marks. */
const holding = (stored: Record<string, AttendanceStatus>): Prefill => ({ ...answer([], []), stored: new Map(Object.entries(stored)) });
/** The saved marks could not be read. */
const unread: Prefill = { ...answer([], [], true), storedUnread: true };

type Tree = TestRenderer.ReactTestRenderer;
let tree: Tree | null = null;

const settle = (): Promise<void> => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));

async function render(): Promise<Tree> {
  await act(async () => {
    tree = TestRenderer.create(<AttendanceScreen />);
  });
  await settle();
  return tree!;
}

/** Another lesson, or the same one opened again (the context hands out a new object each time). */
async function open(next: MockLesson): Promise<void> {
  mockLesson = next;
  await act(async () => tree!.update(<AttendanceScreen />));
  await settle();
}

const chosen = (): string[] =>
  tree!.root
    .findAll((n) => typeof n.type === 'string' && n.props.accessibilityState?.selected === true)
    .map((n) => n.props.accessibilityLabel as string)
    .sort();

const mark = (name: string, status: AttendanceStatus) => sv('attendance.markA11y', { name, status: sv(`attendance.statusName.${status}`) });

const hasWords = (words: string): boolean =>
  tree!.root.findAll((n) => (n.type as unknown) === 'Text' && [n.props.children].flat(Infinity).join('') === words).length > 0;

const badged = (name: string): boolean =>
  tree!.root.findAll((n) => n.props.accessibilityLabel === `${name}, ${sv('attendance.reportedAbsent')}`).length > 0;

const labelled = (label: string) => tree!.root.findAll((n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')[0]!;

async function press(label: string): Promise<void> {
  const button = labelled(label);
  await act(async () => button.props.onPress());
  await settle();
}

/** The save button, pressed past its disabled state where it has one: the handler says no by itself. */
const save = (): Promise<void> => press(sv('attendance.submitA11y'));

beforeEach(() => {
  mockLesson = lessonOf('a');
  mockFromList = false;
  mockFocused = true;
  mockNavigate.mockReset();
  prefill.mockReset();
  mockEnqueue.mockClear();
  alert.mockClear();
});

afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = null;
});

describe('what the app fills in follows the latest answer', () => {
  it('keeps no Giltig for a report taken back between two openings', async () => {
    prefill.mockResolvedValueOnce(answer(['s1'], ['s1'])).mockResolvedValue(answer([], []));
    await render();
    expect(chosen()).toEqual([mark('Ada Andersson', 'excused')]);

    await open(lessonOf('a'));

    expect(badged('Ada Andersson')).toBe(false);
    expect(chosen()).toEqual([]);
  });

  it('keeps no mark without its reason where the second opening reads nothing', async () => {
    prefill.mockResolvedValueOnce(answer(['s1'], ['s1'])).mockResolvedValue(answer([], [], true));
    await render();

    await open(lessonOf('a'));

    expect(hasWords(sv('attendance.reportedUnread'))).toBe(true);
    expect(chosen()).toEqual([]);
  });

  it('takes its mark away where somebody else has saved the register since', async () => {
    prefill.mockResolvedValueOnce(answer(['s1'], ['s1'])).mockResolvedValue(answer(['s1'], []));
    await render();

    await open(lessonOf('a'));

    expect(badged('Ada Andersson')).toBe(true);
    expect(chosen()).toEqual([]);
  });

  it('sends no Giltig for a report taken back', async () => {
    prefill.mockResolvedValueOnce(answer(['s1'], ['s1'])).mockResolvedValue(answer([], []));
    await render();
    await press(mark('Bo Berg', 'present'));
    await open(lessonOf('a'));

    await save();

    expect(mockEnqueue.mock.calls).not.toContainEqual(['a', 's1', 'excused', 'u1']);
  });

  it('shows nothing filled in from before while the new answer is awaited', async () => {
    prefill.mockResolvedValueOnce(answer(['s1'], ['s1'])).mockReturnValue(new Promise<Prefill>(() => undefined));
    await render();

    await open(lessonOf('a'));

    expect(chosen()).toEqual([]);
  });

  it('keeps a mark the teacher set, whatever the answer becomes', async () => {
    prefill.mockResolvedValueOnce(answer(['s1'], ['s1'])).mockResolvedValue(answer([], []));
    await render();
    await press(mark('Ada Andersson', 'excused'));

    await open(lessonOf('a'));

    expect(chosen()).toEqual([mark('Ada Andersson', 'excused')]);
  });

  it('shows a wholly filled register as saved once it is, with nothing left to send', async () => {
    prefill.mockResolvedValue(answer(['s1'], ['s1']));
    mockLesson = lessonOf('a', ['s1']);
    await render();

    await save();
    await save();

    expect(mockEnqueue.mock.calls).toEqual([['a', 's1', 'excused', 'u1']]);
    expect(chosen()).toEqual([mark('Ada Andersson', 'excused')]);
    expect(labelled(sv('attendance.submitA11y')).props.disabled).toBe(true);
  });
});

describe('the marks already saved', () => {
  const disabled = (): boolean => labelled(sv('attendance.submitA11y')).props.disabled as boolean;

  it('stand filled in, and only the one the teacher changes is sent', async () => {
    prefill.mockResolvedValue(holding({ s1: 'late', s2: 'present' }));
    await render();

    expect(chosen()).toEqual([mark('Ada Andersson', 'late'), mark('Bo Berg', 'present')]);
    expect(hasWords(sv('attendance.storedKept'))).toBe(true);
    expect(hasWords(sv('attendance.recorded', { done: 2, total: 2 }))).toBe(true);
    expect(disabled()).toBe(true);

    await press(mark('Bo Berg', 'excused'));
    expect(disabled()).toBe(false);
    await save();

    expect(mockEnqueue.mock.calls).toEqual([['a', 's2', 'excused', 'u1']]);
    expect(chosen()).toEqual([mark('Ada Andersson', 'late'), mark('Bo Berg', 'excused')]);
    expect(disabled()).toBe(true);
  });

  it('are not sent again by a tap on the one a pupil already has', async () => {
    prefill.mockResolvedValue(holding({ s1: 'late', s2: 'present' }));
    await render();

    await press(mark('Ada Andersson', 'late'));
    await save();

    expect(disabled()).toBe(true);
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it('wants the rest of a partly saved register of today’s lesson marked, and sends just those', async () => {
    prefill.mockResolvedValue(holding({ s1: 'late' }));
    mockLesson = lessonOf('a', ['s1', 's2'], new Date().toISOString());
    await render();
    await save();
    expect(alert.mock.calls.map((call) => call[0])).toEqual([sv('attendance.incompleteTitle')]);

    await press(mark('Bo Berg', 'present'));
    await save();

    expect(mockEnqueue.mock.calls).toEqual([['a', 's2', 'present', 'u1']]);
  });

  it('are said to be unread where they are, without locking the register: the teacher is asked and sends what they marked', async () => {
    prefill.mockResolvedValue(unread);
    mockLesson = lessonOf('a', ['s1', 's2'], new Date().toISOString());
    await render();
    expect(hasWords(sv('attendance.storedUnread'))).toBe(true);
    expect(hasWords(sv('attendance.storedKept'))).toBe(false);

    await press(mark('Ada Andersson', 'present'));
    expect(disabled()).toBe(false);
    await save();

    expect(alert.mock.calls.at(-1)![1]).toBe(sv('attendance.unmarkedUnreadBody', { count: 1 }));
    expect(mockEnqueue).not.toHaveBeenCalled();

    const anyway = (alert.mock.calls.at(-1)![2] as { text: string; onPress?: () => void }[])[1]!;
    await act(async () => anyway.onPress!());
    await settle();

    expect(mockEnqueue.mock.calls).toEqual([['a', 's1', 'present', 'u1']]);
  });

  it('are read anew at the next opening, over what this screen saved before it', async () => {
    prefill.mockResolvedValueOnce(answer([], [])).mockResolvedValue(holding({ s1: 'late' }));
    mockLesson = lessonOf('a', ['s1']);
    await render();
    await press(mark('Ada Andersson', 'present'));
    await save();
    expect(chosen()).toEqual([mark('Ada Andersson', 'present')]);

    await open(lessonOf('a', ['s1']));

    expect(chosen()).toEqual([mark('Ada Andersson', 'late')]);
  });
});

describe('the marks belong to their lesson', () => {
  it('shows none of one lesson’s marks on another, and keeps them', async () => {
    prefill.mockResolvedValue(answer([], []));
    await render();
    await press(mark('Ada Andersson', 'present'));

    await open(lessonOf('b'));
    expect(chosen()).toEqual([]);
    expect(hasWords(sv('attendance.recorded', { done: 0, total: 2 }))).toBe(true);

    await press(mark('Bo Berg', 'present'));
    expect(chosen()).toEqual([mark('Bo Berg', 'present')]);

    await open(lessonOf('a'));
    expect(chosen()).toEqual([mark('Ada Andersson', 'present')]);
  });

  it('marks nobody on one lesson by another’s reports while its answer is awaited', async () => {
    prefill.mockResolvedValueOnce(answer(['s1'], ['s1'])).mockReturnValue(new Promise<Prefill>(() => undefined));
    await render();
    expect(badged('Ada Andersson')).toBe(true);

    await open(lessonOf('b'));

    expect(badged('Ada Andersson')).toBe(false);
    expect(chosen()).toEqual([]);
  });

  it('drops a late answer for a lesson no longer shown', async () => {
    let arriveA!: (value: Prefill) => void;
    prefill
      .mockReturnValueOnce(new Promise<Prefill>((resolve) => (arriveA = resolve)))
      .mockResolvedValue(answer(['s2'], []));
    await render();
    await open(lessonOf('b'));
    expect(badged('Bo Berg')).toBe(true);

    await act(async () => arriveA(answer(['s1'], ['s1'])));
    await settle();

    expect(badged('Bo Berg')).toBe(true);
    expect(badged('Ada Andersson')).toBe(false);
    expect(chosen()).toEqual([]);
  });

  it('counts and sends the pupils on the list only', async () => {
    prefill.mockResolvedValue(answer([], []));
    await render();
    await press(mark('Ada Andersson', 'present'));
    await press(mark('Bo Berg', 'present'));

    await open(lessonOf('a', ['s1']));
    expect(hasWords(sv('attendance.recorded', { done: 1, total: 1 }))).toBe(true);

    await save();

    expect(mockEnqueue.mock.calls).toEqual([['a', 's1', 'present', 'u1']]);
  });
});

describe('unmarked pupils at saving', () => {
  const EARLIER = '2026-10-19T08:10:00Z';
  const TODAY = '2026-10-22T08:10:00Z';
  const LATER = '2026-10-23T08:10:00Z';

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-10-22T12:00:00Z'), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
    prefill.mockResolvedValue(answer([], []));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  /** The buttons of the latest dialog. */
  const buttons = () => (alert.mock.calls.at(-1)![2] ?? []) as { text: string; style?: string; onPress?: () => void }[];

  it('asks about an earlier day’s lesson, and saves the marked ones only when told to', async () => {
    mockLesson = lessonOf('a', ['s1', 's2'], EARLIER);
    await render();
    await press(mark('Ada Andersson', 'present'));
    expect(labelled(sv('attendance.submitA11y')).props.disabled).toBe(false);

    await save();

    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0]![0]).toBe('Omarkerade elever');
    expect(alert.mock.calls[0]![1]).toBe(
      '1 elev saknar markering och sparas inte. Har någon börjat i gruppen efter lektionen ska hen lämnas omarkerad.',
    );
    expect(buttons().map((button) => [button.text, button.style ?? null])).toEqual([
      ['Avbryt', 'cancel'],
      ['Spara ändå', null],
    ]);
    // Avbryt has nothing to run: nothing is saved, and the mark stands.
    expect(buttons()[0]!.onPress).toBeUndefined();
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(chosen()).toEqual([mark('Ada Andersson', 'present')]);

    await act(async () => buttons()[1]!.onPress!());
    await settle();

    expect(mockEnqueue.mock.calls).toEqual([['a', 's1', 'present', 'u1']]);
  });

  it('counts the unmarked in the question, not the marked', async () => {
    mockLesson = lessonOf('a', ['s1', 's2', 's3'], EARLIER);
    await render();
    await press(mark('Ada Andersson', 'present'));

    await save();

    expect(alert.mock.calls.at(-1)![1]).toBe(
      '2 elever saknar markering och sparas inte. Har någon börjat i gruppen efter lektionen ska hen lämnas omarkerad.',
    );
  });

  it('needs one mark for an earlier day’s lesson too', async () => {
    mockLesson = lessonOf('a', ['s1', 's2'], EARLIER);
    await render();
    expect(labelled(sv('attendance.submitA11y')).props.disabled).toBe(true);

    await save();

    expect(alert.mock.calls.map((call) => call[0])).toEqual([sv('attendance.incompleteTitle')]);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  it.each([
    ['today’s', TODAY],
    ['a later day’s', LATER],
  ])('wants everyone marked in %s lesson', async (_which, startTime) => {
    mockLesson = lessonOf('a', ['s1', 's2'], startTime);
    await render();
    await press(mark('Ada Andersson', 'present'));
    expect(labelled(sv('attendance.submitA11y')).props.disabled).toBe(true);

    await save();

    expect(alert.mock.calls.map((call) => [call[0], call[2]])).toEqual([[sv('attendance.incompleteTitle'), undefined]]);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });
});

describe('a register opened from the list of open lessons', () => {
  const back = `‹ ${sv('openLessons.title')}`;
  const listed = (): boolean => hasWords(back);
  const pressBack = async (): Promise<void> => {
    const button = tree!.root.findAll(
      (n) => typeof n.props.onPress === 'function' && n.findAll((m) => (m.type as unknown) === 'Text' && [m.props.children].flat(Infinity).join('') === back).length > 0,
    )[0]!;
    await act(async () => button.props.onPress());
  };
  let hardware: (() => boolean | null | undefined) | null = null;
  const remove = jest.fn();

  beforeEach(() => {
    hardware = null;
    listen.mockImplementation((_event, handler) => {
      hardware = () => handler({} as Parameters<typeof handler>[0]);
      return { remove };
    });
    prefill.mockResolvedValue(answer([], []));
  });

  it('has a button back to the list, there after saving too, and Android’s button goes there', async () => {
    mockFromList = true;
    mockLesson = lessonOf('a', ['s1']);
    await render();
    expect(listed()).toBe(true);

    await press(mark('Ada Andersson', 'present'));
    await save();
    expect(listed()).toBe(true);

    await pressBack();
    expect(mockNavigate).toHaveBeenCalledWith('/(app)/open-lessons');

    mockNavigate.mockReset();
    expect(hardware!()).toBe(true);
    expect(mockNavigate).toHaveBeenCalledWith('/(app)/open-lessons');
  });

  // The tabs keep the register mounted: Android's button on another tab must not lead to the list.
  it('leaves Android’s button alone while the register is not the screen that is seen', async () => {
    mockFocused = false;
    mockFromList = true;
    mockLesson = lessonOf('a', ['s1']);
    await render();

    expect(listed()).toBe(true);
    expect(hardware).toBeNull();
  });

  it('has neither from the schedule, and lets go of Android’s button when another lesson is opened', async () => {
    await render();
    expect(listed()).toBe(false);
    expect(hardware).toBeNull();

    mockFromList = true;
    await open(lessonOf('b'));
    expect(listed()).toBe(true);

    mockFromList = false;
    await open(lessonOf('c'));
    expect(listed()).toBe(false);
    expect(remove).toHaveBeenCalled();
  });
});
