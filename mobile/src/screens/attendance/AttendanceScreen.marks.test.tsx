/**
 * The register's marks: whose they are, what the app fills in and takes back, what an earlier day's lesson may leave
 * unmarked, and the way back to the list of open lessons.
 */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { AccessibilityInfo, Alert, BackHandler } from 'react-native';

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
      require('react').useEffect(() => (mockFocused ? effect() : undefined), [effect, mockFocused]);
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
/** What the phone knows is wrong with the sync: refused marks are one thing. */
let mockProblem: { code: 'RECORDS_REFUSED'; count: number } | null = null;
jest.mock('../../context/SyncContext', () => {
  const value = {
    get syncState() {
      return { status: 'connected', lastSyncedAt: null, pendingCount: 0, problem: mockProblem };
    },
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
  onlyQueued: false,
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

const disabled = (): boolean => labelled(sv('attendance.submitA11y')).props.disabled as boolean;

/** The save button, pressed past its disabled state where it has one: the handler says no by itself. */
const save = (): Promise<void> => press(sv('attendance.submitA11y'));

/** The tab left and come back to. */
async function comeBack(): Promise<void> {
  mockFocused = false;
  await act(async () => tree!.update(<AttendanceScreen />));
  mockFocused = true;
  await act(async () => tree!.update(<AttendanceScreen />));
  await settle();
}

beforeEach(() => {
  mockProblem = null;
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

  it.each([
    ['a tap on the mark the pupil already has', ['late'] as const],
    ['a change taken back', ['present', 'late'] as const],
  ])('send nothing later for %s, whatever has been saved since', async (_what, taps) => {
    prefill.mockResolvedValueOnce(holding({ s1: 'late', s2: 'present' })).mockResolvedValue(holding({ s1: 'excused', s2: 'present' }));
    await render();
    for (const status of taps) await press(mark('Ada Andersson', status));

    await open(lessonOf('a'));

    expect(chosen()).toEqual([mark('Ada Andersson', 'excused'), mark('Bo Berg', 'present')]);
    expect(disabled()).toBe(true);
  });

  it('send nothing later for a tap made while they were read that says the same', async () => {
    let arrive!: (value: Prefill) => void;
    prefill
      .mockReturnValueOnce(new Promise<Prefill>((resolve) => (arrive = resolve)))
      .mockResolvedValue(holding({ s1: 'excused', s2: 'present' }));
    await render();
    await press(mark('Ada Andersson', 'late'));
    await act(async () => arrive(holding({ s1: 'late', s2: 'present' })));
    await settle();

    await open(lessonOf('a'));

    expect(chosen()).toEqual([mark('Ada Andersson', 'excused'), mark('Bo Berg', 'present')]);
    expect(disabled()).toBe(true);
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

  it('are not sent again by the dialog that leaves pupils unmarked', async () => {
    prefill.mockResolvedValue(holding({ s1: 'late' }));
    mockLesson = lessonOf('a', ['s1', 's2', 's3']);
    await render();
    await press(mark('Bo Berg', 'present'));
    await save();

    const anyway = (alert.mock.calls.at(-1)![2] as { onPress?: () => void }[])[1]!;
    await act(async () => anyway.onPress!());
    await settle();

    expect(mockEnqueue.mock.calls).toEqual([['a', 's2', 'present', 'u1']]);
  });

  it('keep what an earlier save from this screen sent, through a second one', async () => {
    prefill.mockResolvedValue(holding({ s1: 'late', s2: 'present' }));
    await render();
    await press(mark('Ada Andersson', 'present'));
    await save();
    await press(mark('Bo Berg', 'excused'));
    await save();

    expect(chosen()).toEqual([mark('Ada Andersson', 'present'), mark('Bo Berg', 'excused')]);
    expect(disabled()).toBe(true);
    expect(mockEnqueue.mock.calls).toEqual([['a', 's1', 'present', 'u1'], ['a', 's2', 'excused', 'u1']]);
  });

  it('are not claimed where there are none, or where they could not all be read', async () => {
    prefill.mockResolvedValueOnce(answer([], [])).mockResolvedValue({ ...holding({ s1: 'late' }), storedUnread: true, unread: true });
    await render();
    expect(hasWords(sv('attendance.storedKept'))).toBe(false);

    await open(lessonOf('a'));

    expect(hasWords(sv('attendance.storedKept'))).toBe(false);
    expect(hasWords(sv('attendance.storedUnread'))).toBe(true);
  });

  it('leave a pupil left out of a save unmarked, though the answer that fills comes after it', async () => {
    let arrive!: (value: Prefill) => void;
    prefill.mockReturnValue(new Promise<Prefill>((resolve) => (arrive = resolve)));
    await render();
    await press(mark('Bo Berg', 'present'));
    await save();
    await act(async () => (alert.mock.calls.at(-1)![2] as { onPress?: () => void }[])[1]!.onPress!());
    await settle();

    await act(async () => arrive(answer(['s1'], ['s1'])));
    await settle();

    expect(chosen()).toEqual([mark('Bo Berg', 'present')]);
  });

  it('are said to a screen reader to be unread, once, where they are', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    prefill.mockResolvedValueOnce(unread).mockResolvedValue(answer([], [], true));

    await render();
    expect(announce.mock.calls).toEqual([[`${sv('attendance.storedUnread')} ${sv('attendance.reportedUnread')}`]]);

    announce.mockClear();
    await open(lessonOf('a'));
    expect(announce.mock.calls).toEqual([[sv('attendance.reportedUnread')]]);
    announce.mockRestore();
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

describe('the register read again', () => {
  const late = holding({ s1: 'late', s2: 'present' });
  /** Never answered: a read that is still on its way. */
  const pending = (): Promise<Prefill> => new Promise<Prefill>(() => undefined);

  it('is read when the tab gets the focus back, and shows what is saved by then without touching an unsaved mark', async () => {
    prefill.mockResolvedValueOnce(late).mockResolvedValue(holding({ s1: 'excused', s2: 'late' }));
    await render();
    expect(prefill).toHaveBeenCalledTimes(1);
    await press(mark('Bo Berg', 'absent'));

    await comeBack();

    expect(prefill).toHaveBeenCalledTimes(2);
    expect(chosen()).toEqual([mark('Ada Andersson', 'excused'), mark('Bo Berg', 'absent')]);
  });

  it('keeps what is shown while the new answer is on its way', async () => {
    prefill.mockResolvedValueOnce(late).mockReturnValue(pending());
    await render();

    await comeBack();

    expect(chosen()).toEqual([mark('Ada Andersson', 'late'), mark('Bo Berg', 'present')]);
    expect(hasWords(sv('attendance.storedReading'))).toBe(false);
  });

  it('is read when the phone learns of refused marks, which then no longer stand as saved', async () => {
    prefill.mockResolvedValueOnce(holding({ s2: 'present' })).mockResolvedValue(holding({ s2: 'present' }));
    mockLesson = lessonOf('a');
    await render();
    await press(mark('Ada Andersson', 'late'));
    await save();
    expect(chosen()).toEqual([mark('Ada Andersson', 'late'), mark('Bo Berg', 'present')]);

    mockProblem = { code: 'RECORDS_REFUSED', count: 1 };
    await act(async () => tree!.update(<AttendanceScreen />));
    await settle();

    expect(prefill).toHaveBeenCalledTimes(2);
    expect(chosen()).toEqual([mark('Bo Berg', 'present')]);
  });

  it.each([
    ['none of it came', { ...unread }],
    ['the reported absences did not come', { ...late, stored: new Map([['s1', 'excused' as const]]), unread: true }],
  ])('changes nothing where all had come before and %s', async (_what, second) => {
    prefill.mockResolvedValueOnce(late).mockResolvedValue(second);
    await render();

    await comeBack();

    expect(chosen()).toEqual([mark('Ada Andersson', 'late'), mark('Bo Berg', 'present')]);
    expect(hasWords(sv('attendance.storedUnread'))).toBe(false);
    expect(hasWords(sv('attendance.reportedUnread'))).toBe(false);
  });

  it('takes a later answer where the first one could not read it all', async () => {
    prefill.mockResolvedValueOnce(unread).mockResolvedValue(late);
    await render();

    await comeBack();

    expect(chosen()).toEqual([mark('Ada Andersson', 'late'), mark('Bo Berg', 'present')]);
    expect(hasWords(sv('attendance.storedUnread'))).toBe(false);
  });

  it('keeps a save made while it is on its way over what it says', async () => {
    let arrive!: (value: Prefill) => void;
    prefill.mockResolvedValueOnce(late).mockReturnValue(new Promise<Prefill>((resolve) => (arrive = resolve)));
    await render();
    await comeBack();
    await press(mark('Ada Andersson', 'present'));
    await save();
    await act(async () => arrive(late));
    await settle();

    expect(chosen()).toEqual([mark('Ada Andersson', 'present'), mark('Bo Berg', 'present')]);
    expect(disabled()).toBe(true);
  });

  it('does not drop a change back to what that answer says, made after a save it has not seen', async () => {
    let arrive!: (value: Prefill) => void;
    prefill.mockResolvedValueOnce(late).mockReturnValue(new Promise<Prefill>((resolve) => (arrive = resolve)));
    await render();
    await comeBack();
    await press(mark('Ada Andersson', 'present'));
    await save();
    await press(mark('Ada Andersson', 'late'));
    await act(async () => arrive(late));
    await settle();

    expect(chosen()).toEqual([mark('Ada Andersson', 'late'), mark('Bo Berg', 'present')]);
    expect(disabled()).toBe(false);
  });
});

describe('what the register says about what is saved', () => {
  const words = (): string[] => [sv('attendance.storedReading'), sv('attendance.storedKept'), sv('attendance.storedUnread'), sv('attendance.storedWaiting')].filter(hasWords);
  const liveRegion = () => tree!.root.find((n) => typeof n.type === 'string' && n.props.accessibilityLiveRegion === 'polite');
  const inLiveRegion = (text: string): boolean =>
    liveRegion().findAll((n) => (n.type as unknown) === 'Text' && [n.props.children].flat(Infinity).join('') === text).length > 0;

  it('says that it is being read until the answer is here, and saving does not wait for it', async () => {
    let arrive!: (value: Prefill) => void;
    prefill.mockReturnValue(new Promise<Prefill>((resolve) => (arrive = resolve)));
    await render();
    expect(words()).toEqual([sv('attendance.storedReading')]);
    await press(mark('Ada Andersson', 'present'));
    await press(mark('Bo Berg', 'present'));
    expect(disabled()).toBe(false);

    await act(async () => arrive(answer([], [])));
    await settle();

    expect(words()).toEqual([]);
  });

  it('says where it cannot reach the server that the marks shown wait to be sent', async () => {
    prefill.mockResolvedValue({ ...unread, stored: new Map([['s1', 'late']]), onlyQueued: true });
    await render();

    expect(words()).toEqual([sv('attendance.storedWaiting')]);
    expect(inLiveRegion(sv('attendance.storedWaiting'))).toBe(true);
  });

  it('puts what it says in the live region: that the marks are filled in, and that they could not be read', async () => {
    prefill.mockResolvedValueOnce(holding({ s1: 'late' })).mockResolvedValue(unread);
    await render();
    expect(inLiveRegion(sv('attendance.storedKept'))).toBe(true);

    await open(lessonOf('a'));

    expect(inLiveRegion(sv('attendance.storedUnread'))).toBe(true);
  });

  it('tells a screen reader once for an opening that the marks are filled in', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    prefill.mockResolvedValue(holding({ s1: 'late' }));

    await render();
    await comeBack();

    expect(announce.mock.calls).toEqual([[sv('attendance.storedKept')]]);
    announce.mockRestore();
  });

  it('tells a screen reader once for an opening what could not be read, in the words shown', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    prefill.mockResolvedValue({ ...unread, stored: new Map([['s1', 'late']]), onlyQueued: true });

    await render();
    await comeBack();

    expect(announce.mock.calls).toEqual([[`${sv('attendance.storedWaiting')} ${sv('attendance.reportedUnread')}`]]);
    announce.mockRestore();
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
