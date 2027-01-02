import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Alert, Text } from 'react-native';

/** The register's way into the lesson's topic and homework: for the lesson it is taken for. */

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('react').useEffect(effect, [effect]);
  },
}));

jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../context/AuthContext', () => {
  const value = { authState: { isAuthenticated: true, teacherId: 'u1', role: 'TEACHER', teaches: false } };
  return { useAuth: () => value };
});
const mockLesson = { id: 'l-7', startTime: '2026-10-19T08:10:00Z', endTime: '2026-10-19T09:00:00Z', subjectName: 'Matematik', roomName: 'B204', studentIds: [] as string[] };
jest.mock('../../context/SyncContext', () => {
  const value = {
    syncState: { status: 'connected', lastSyncedAt: null, pendingCount: 0, problem: null },
    get activeLesson() {
      return mockLesson;
    },
    activeLessonFromCache: false,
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
/* The sheet has its own test; here it says for whom it was opened. */
jest.mock('./CallHomeSheet', () => ({
  CallHomeSheet: ({ pupil }: { readonly pupil: { readonly name: string } }) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Text: Words } = require('react-native');
    return <Words>{`sheet:${pupil.name}`}</Words>;
  },
}));
jest.mock('../../services/registerPrefill', () => ({
  fetchPrefill: jest.fn(async () => ({ reported: new Set<string>(), fill: [], stored: new Map(), storedUnread: false, onlyQueued: false, unread: false })),
}));

import { AttendanceScreen } from './AttendanceScreen';
import { fetchPrefill, type Prefill } from '../../services/registerPrefill';
import { translatorFor } from '../../i18n';

const sv = translatorFor('sv');

it('opens ämne och läxa of the lesson on the register', async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<AttendanceScreen />);
  });
  const entry = tree.root
    .findAll((n) => typeof n.props.onPress === 'function')
    .find((n) => n.findAllByType(Text).some((text) => text.props.children === sv('lessonLog.title')))!;
  await act(async () => entry.props.onPress());
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/(app)/lesson-log', params: { id: 'l-7' } });
  await act(async () => tree.unmount());
});

const prefill = jest.mocked(fetchPrefill);
/** What the register was read as: nothing reported, nothing saved and every read answered, unless the test says. */
const read = (over: Partial<Prefill> = {}): Prefill => ({ reported: new Set(), fill: [], stored: new Map(), storedUnread: false, onlyQueued: false, unread: false, ...over });

/** The marks that are chosen on the register, by the words a screen reader hears. */
const chosen = (tree: TestRenderer.ReactTestRenderer): string[] =>
  tree.root
    .findAll((n) => typeof n.type === 'string' && n.props.accessibilityState?.selected === true)
    .map((n) => n.props.accessibilityLabel as string);

const mark = (name: string, status: 'present' | 'excused') => sv('attendance.markA11y', { name, status: sv(`attendance.statusName.${status}`) });

const hasWords = (tree: TestRenderer.ReactTestRenderer, words: string): boolean =>
  tree.root.findAll((n) => (n.type as unknown) === 'Text' && [n.props.children].flat(Infinity).join('') === words).length > 0;

async function register(): Promise<TestRenderer.ReactTestRenderer> {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<AttendanceScreen />);
  });
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  return tree;
}

it('says the day of a lesson that is not today’s, and only of such a lesson', async () => {
  jest.useFakeTimers({ now: new Date('2026-10-19T12:00:00Z'), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
  try {
    const meta = async (): Promise<string> => {
      const tree = await register();
      const line = tree.root
        .findAll((n) => (n.type as unknown) === 'Text')
        .map((n) => [n.props.children].flat(Infinity).join(''))
        .find((text) => text.includes('B204'))!;
      await act(async () => tree.unmount());
      return line;
    };
    expect(await meta()).toBe('B204  ·  08:10–09:00');
    jest.setSystemTime(new Date('2026-10-22T12:00:00Z'));
    expect(await meta()).toBe('måndag 19 oktober  ·  B204  ·  08:10–09:00');
  } finally {
    jest.useRealTimers();
  }
});

describe('Anmäld frånvaro in the register', () => {
  beforeEach(() => {
    mockLesson.studentIds = ['s1', 's2'];
    prefill.mockReset();
  });

  it('marks the pupils the answer fills in, and says of each who was reported', async () => {
    prefill.mockResolvedValue(read({ reported: new Set(['s1']), fill: ['s1'] }));
    const tree = await register();

    expect(prefill).toHaveBeenCalledWith('l-7', 'u1');
    expect(chosen(tree)).toEqual([mark('Ada Andersson', 'excused')]);
    expect(tree.root.findAll((n) => n.props.accessibilityLabel === `Ada Andersson, ${sv('attendance.reportedAbsent')}`).length).toBeGreaterThan(0);
    expect(hasWords(tree, sv('attendance.recorded', { done: 1, total: 2 }))).toBe(true);
    await act(async () => tree.unmount());
  });

  it('never writes over a mark the teacher made before the answer came', async () => {
    let arrive!: (value: Prefill) => void;
    prefill.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    const tree = await register();

    const present = tree.root.findAll((n) => n.props.accessibilityLabel === mark('Ada Andersson', 'present') && typeof n.props.onPress === 'function')[0]!;
    await act(async () => present.props.onPress());
    await act(async () => arrive(read({ reported: new Set(['s1', 's2']), fill: ['s1', 's2'] })));

    expect(chosen(tree).sort()).toEqual([mark('Ada Andersson', 'present'), mark('Bo Berg', 'excused')].sort());
    await act(async () => tree.unmount());
  });

  it('sends the marks of the pupils on the list, and fills nothing in once they are saved', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    let arrive!: (value: Prefill) => void;
    prefill.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
    const tree = await register();

    for (const name of ['Ada Andersson', 'Bo Berg']) {
      const present = tree.root.findAll((n) => n.props.accessibilityLabel === mark(name, 'present') && typeof n.props.onPress === 'function')[0]!;
      await act(async () => present.props.onPress());
    }
    const submit = tree.root.findAll((n) => n.props.accessibilityLabel === sv('attendance.submitA11y') && typeof n.props.onPress === 'function')[0]!;
    await act(async () => submit.props.onPress());
    await act(async () => arrive(read({ reported: new Set(['s1']), fill: ['s1'] })));

    expect(mockEnqueue.mock.calls).toEqual([
      ['l-7', 's1', 'present', 'u1'],
      ['l-7', 's2', 'present', 'u1'],
    ]);
    // What was saved stands as saved, and the fill that arrived late takes no part.
    expect(chosen(tree).sort()).toEqual([mark('Ada Andersson', 'present'), mark('Bo Berg', 'present')].sort());
    alert.mockRestore();
    await act(async () => tree.unmount());
  });

  it('marks nobody where the answer fills in nothing, and still says who was reported', async () => {
    prefill.mockResolvedValue(read({ reported: new Set(['s2']) }));
    const tree = await register();

    expect(chosen(tree)).toEqual([]);
    expect(hasWords(tree, sv('attendance.reportedAbsent'))).toBe(true);
    expect(hasWords(tree, sv('attendance.reportedUnread'))).toBe(false);
    await act(async () => tree.unmount());
  });

  it('says so where the reported absences could not be read', async () => {
    prefill.mockResolvedValue(read({ unread: true }));
    const tree = await register();

    expect(hasWords(tree, sv('attendance.reportedUnread'))).toBe(true);
    await act(async () => tree.unmount());
  });
});

describe('Ring hem from the register', () => {
  const noon = '2026-10-19T12:00:00Z';
  const open = async (): Promise<TestRenderer.ReactTestRenderer> => {
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(<AttendanceScreen />);
    });
    return tree;
  };
  const named = (tree: TestRenderer.ReactTestRenderer, label: string) =>
    tree.root.findAll((n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function');
  const sheets = (tree: TestRenderer.ReactTestRenderer): string[] =>
    tree.root
      .findAll((n) => typeof n.type === 'string' && typeof n.props.children === 'string' && n.props.children.startsWith('sheet:'))
      .map((n) => n.props.children as string);

  /** The button under a pupil's name, by the words a screen reader hears. */
  const ring = (name: string): string => `${sv('callHome.action')}, ${name}`;

  afterEach(() => {
    jest.useRealTimers();
    mockLesson.studentIds = [];
    mockLesson.id = 'l-7';
    prefill.mockReset();
  });

  beforeEach(() => {
    prefill.mockResolvedValue(read());
  });

  it('opens the sheet for the pupil pressed on a lesson of today', async () => {
    jest.useFakeTimers({ now: new Date(noon), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
    mockLesson.studentIds = ['s1', 's2'];
    const tree = await open();
    expect(sheets(tree)).toEqual([]);
    await act(async () => named(tree, ring('Ada Andersson'))[0]!.props.onPress());
    expect(sheets(tree)).toEqual(['sheet:Ada Andersson']);
    await act(async () => tree.unmount());
  });

  it('has a button of its own for it: the name and a reported absence are read and are not pressed', async () => {
    jest.useFakeTimers({ now: new Date(noon), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
    mockLesson.studentIds = ['s1', 's2'];
    prefill.mockResolvedValue(read({ reported: new Set(['s1']) }));
    const tree = await register();
    const heard = `Ada Andersson, ${sv('attendance.reportedAbsent')}`;
    const name = tree.root.findAll((n) => typeof n.type === 'string' && n.props.accessibilityLabel === heard);
    expect(name.length).toBe(1);
    expect(name[0]!.props.accessible).toBe(true);
    // Nothing that is pressed holds the name.
    const pressed = tree.root
      .findAll((n) => typeof n.props.onPress === 'function')
      .filter((n) => n.findAll((inner) => (inner.type as unknown) === 'Text' && inner.props.children === 'Ada Andersson').length > 0);
    expect(pressed.length).toBe(0);
    await act(async () => tree.unmount());
  });

  it('closes the sheet when another lesson comes on the register', async () => {
    jest.useFakeTimers({ now: new Date(noon), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
    mockLesson.studentIds = ['s1', 's2'];
    const tree = await open();
    await act(async () => named(tree, ring('Ada Andersson'))[0]!.props.onPress());
    mockLesson.id = 'l-8';
    await act(async () => tree.update(<AttendanceScreen />));
    expect(sheets(tree).length).toBe(0);
    await act(async () => tree.unmount());
  });

  it('offers it on no lesson of another day', async () => {
    jest.useFakeTimers({ now: new Date('2026-10-20T12:00:00Z'), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] });
    mockLesson.studentIds = ['s1', 's2'];
    const tree = await open();
    // A count, not the instances themselves: a failure that prints them takes minutes.
    expect(named(tree, ring('Ada Andersson')).length).toBe(0);
    await act(async () => tree.unmount());
  });
});
