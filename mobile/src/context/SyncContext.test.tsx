/** The lesson a register is taken for: its opener's, whoever signs in on the phone next. */
import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { CalendarLesson, CalendarLessonUpdatedPayload } from '../types';

jest.mock('../services/crisisQueue', () => ({ flushCrisisQueue: jest.fn(async () => undefined) }));
jest.mock('../services/database/localDatabase', () => ({
  initDatabase: jest.fn(async () => undefined),
  upsertCalendarLesson: jest.fn(async () => undefined),
}));
jest.mock('../services/sync/attendance_sync_worker', () => ({
  AttendanceSyncWorker: class {
    start(): void {}
    stop(): void {}
  },
}));
let mockBroadcast: ((payload: unknown) => void) | null = null;
jest.mock('../services/sync/websocket_client', () => ({
  WebSocketClient: class {
    constructor(onLessonUpdated: (payload: unknown) => void) {
      mockBroadcast = onLessonUpdated;
    }
    async connect(): Promise<void> {}
    disconnect(): void {}
  },
}));
let mockWho: string | null = 'u1';
jest.mock('./AuthContext', () => ({
  useAuth: () => ({ authState: { isAuthenticated: mockWho !== null, teacherId: mockWho } }),
}));
jest.mock('./NetworkContext', () => ({
  useNetwork: () => ({ networkState: { isConnected: true, isInternetReachable: true } }),
}));

import { SyncProvider, useSync } from './SyncContext';

const lesson = { id: 'l-1', subjectName: 'Matematik', studentIds: ['s1'] } as unknown as CalendarLesson;

let sync!: ReturnType<typeof useSync>;
function Probe(): null {
  sync = useSync();
  return null;
}

const app = () => (
  <SyncProvider>
    <Probe />
  </SyncProvider>
);

// Each test starts signed in as the first teacher, in whichever order they run.
beforeEach(() => {
  mockWho = 'u1';
});

it('hands an opened lesson to its opener only, and keeps where it was opened from through an update', async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(app());
  });
  try {
    await act(async () => sync.setActiveLesson(lesson, { fromCache: true, fromList: true }));
    expect([sync.activeLesson?.id, sync.activeLessonFromCache, sync.activeLessonFromList]).toEqual(['l-1', true, true]);

    const updatedLesson = { ...lesson, subjectName: 'Svenska' };
    await act(async () => mockBroadcast!({ lessonId: 'l-1', updatedLesson } as unknown as CalendarLessonUpdatedPayload));
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    expect([sync.activeLesson?.subjectName, sync.activeLessonFromCache, sync.activeLessonFromList]).toEqual(['Svenska', false, true]);

    for (const next of [null, 'u2']) {
      mockWho = next;
      await act(async () => tree.update(app()));
      expect([next, sync.activeLesson, sync.activeLessonFromList]).toEqual([next, null, false]);
    }
  } finally {
    await act(async () => tree.unmount());
  }
});

it('lets whoever signs in next open a lesson of their own', async () => {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(app());
  });
  try {
    for (const next of [null, 'u2']) {
      mockWho = next;
      await act(async () => tree.update(app()));
    }
    await act(async () => sync.setActiveLesson(lesson));
    expect(sync.activeLesson?.id).toBe('l-1');
  } finally {
    await act(async () => tree.unmount());
  }
});
