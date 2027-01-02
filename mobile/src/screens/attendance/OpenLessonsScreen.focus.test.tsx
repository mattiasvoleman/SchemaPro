/** The list of open lessons and its count on the schedule are read again each time their screen is seen. */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));

const mockFocus = new Set<() => void>();
jest.mock('expo-router', () => {
  const router = { push: jest.fn(), navigate: jest.fn() };
  return {
    useRouter: () => router,
    useFocusEffect: (effect: () => void) => {
      mockFocus.add(effect);
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('react').useEffect(effect, [effect]);
    },
  };
});
jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../context/SyncContext', () => {
  const value = { setActiveLesson: jest.fn() };
  return { useSync: () => value };
});
jest.mock('../../context/AuthContext', () => {
  const value = { authState: { isAuthenticated: true, teacherId: 'u1', role: 'TEACHER', teaches: false } };
  return { useAuth: () => value };
});
jest.mock('../../services/openLessons', () => ({ fetchOpenLessons: jest.fn(async () => ({ openAfterDays: 2, open: [] })) }));
jest.mock('../../services/queuedRegisters', () => ({ queuedLessonIds: jest.fn(async () => new Set<string>()) }));
jest.mock('../../services/roster', () => ({ openLessonForAttendance: jest.fn() }));

import { OpenLessonsScreen } from './OpenLessonsScreen';
import { useOpenLessonCount, type OpenCount } from '../schedule/OpenLessonsRow';
import { fetchOpenLessons, type OpenLessons } from '../../services/openLessons';
import { queuedLessonIds } from '../../services/queuedRegisters';

const settle = (): Promise<void> => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));

function Count(): null {
  useOpenLessonCount();
  return null;
}

it.each([
  ['the list', <OpenLessonsScreen key="list" />],
  ['the count on the schedule', <Count key="count" />],
])('reads %s again when the screen gets focus again', async (_what, element) => {
  mockFocus.clear();
  jest.mocked(fetchOpenLessons).mockClear();
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(element);
  });
  await settle();
  expect(fetchOpenLessons).toHaveBeenCalledTimes(1);

  await act(async () => mockFocus.forEach((effect) => effect()));
  await settle();

  expect(fetchOpenLessons).toHaveBeenCalledTimes(2);
  await act(async () => tree.unmount());
});

const lessons = (...subjects: string[]): OpenLessons => ({
  openAfterDays: 2,
  open: subjects.map((subjectName) => ({
    lessonId: subjectName,
    date: '2026-10-12',
    startsAt: '2026-10-12T08:00:00.000Z',
    endsAt: '2026-10-12T09:00:00.000Z',
    subjectName,
    groupName: '7A',
    overdue: false,
  })),
});

describe('an older read that answers after a newer one', () => {
  beforeEach(() => {
    jest.mocked(queuedLessonIds).mockReset().mockResolvedValue(new Set<string>());
  });

  /** Renders `element`, reads twice (the mount and a second focus) and then lets the first read answer. */
  async function answeredLate(element: React.JSX.Element, newer: OpenLessons, older: OpenLessons): Promise<TestRenderer.ReactTestRenderer> {
    let late!: (value: OpenLessons) => void;
    jest
      .mocked(fetchOpenLessons)
      .mockReset()
      .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
      .mockResolvedValue(newer);
    mockFocus.clear();
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(element);
    });
    await act(async () => mockFocus.forEach((effect) => effect()));
    await settle();
    await act(async () => late(older));
    await settle();
    return tree;
  }

  it('does not replace the list', async () => {
    const tree = await answeredLate(<OpenLessonsScreen />, lessons('Svenska'), lessons('Bild'));
    const drawn = (words: string): boolean =>
      tree.root.findAll((n) => (n.type as unknown) === 'Text' && [n.props.children].flat(Infinity).join('') === words).length > 0;

    expect([drawn('Svenska'), drawn('Bild')]).toEqual([true, false]);
    await act(async () => tree.unmount());
  });

  it('does not replace what waits on the phone', async () => {
    let late!: (value: Set<string>) => void;
    jest
      .mocked(queuedLessonIds)
      .mockReturnValueOnce(new Promise((resolve) => (late = resolve)))
      .mockResolvedValue(new Set(['Svenska']));
    jest.mocked(fetchOpenLessons).mockReset().mockResolvedValue(lessons('Svenska'));
    mockFocus.clear();
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(<OpenLessonsScreen />);
    });
    await act(async () => mockFocus.forEach((effect) => effect()));
    await settle();

    await act(async () => late(new Set()));
    await settle();

    const saved = tree.root.findAll(
      (n) => (n.type as unknown) === 'Text' && n.props.children === 'Sparad i telefonen, skickas när det finns nät',
    );
    expect(saved.length).toBeGreaterThan(0);
    await act(async () => tree.unmount());
  });

  it('does not replace the count on the schedule', async () => {
    let count: OpenCount = null;
    function Shown(): null {
      count = useOpenLessonCount().count;
      return null;
    }
    const tree = await answeredLate(<Shown />, lessons('Svenska'), lessons('Bild', 'Slöjd', 'Musik'));

    expect(count).toBe(1);
    await act(async () => tree.unmount());
  });
});
