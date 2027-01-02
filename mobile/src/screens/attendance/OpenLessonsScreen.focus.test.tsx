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
import { useOpenLessonCount } from '../schedule/OpenLessonsRow';
import { fetchOpenLessons } from '../../services/openLessons';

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
