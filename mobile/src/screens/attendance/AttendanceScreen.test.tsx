import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';

/** The register's way into the lesson's topic and homework: for the lesson it is taken for. */

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('expo-system-ui', () => ({ setBackgroundColorAsync: jest.fn(async () => undefined) }));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

jest.mock('../../context/LocaleContext', () => {
  const value = { t: require('../../i18n').translatorFor('sv'), locale: 'sv', setLocale: jest.fn() };
  return { useI18n: () => value };
});
jest.mock('../../context/AuthContext', () => {
  const value = { authState: { isAuthenticated: true, teacherId: 'u1', role: 'TEACHER', teaches: false } };
  return { useAuth: () => value };
});
jest.mock('../../context/SyncContext', () => {
  const value = {
    syncState: { status: 'connected', lastSyncedAt: null, pendingCount: 0, problem: null },
    activeLesson: { id: 'l-7', startTime: '2026-10-19T08:10:00Z', endTime: '2026-10-19T09:00:00Z', subjectName: 'Matematik', roomName: 'B204', studentIds: [] },
    activeLessonFromCache: false,
    triggerManualSync: jest.fn(),
    refusedLessons: jest.fn(async () => []),
    discardRefused: jest.fn(),
  };
  return { useSync: () => value };
});
jest.mock('../../hooks/useBiometrics', () => ({ useBiometrics: () => ({ authenticate: jest.fn(), isAuthenticating: false }) }));
jest.mock('../../hooks/useOfflineAttendance', () => ({ useOfflineAttendance: () => ({ enqueue: jest.fn(), isSubmitting: false }) }));
jest.mock('../../services/database/localDatabase', () => ({ getStudentsByIds: jest.fn(async () => []) }));

import { AttendanceScreen } from './AttendanceScreen';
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
