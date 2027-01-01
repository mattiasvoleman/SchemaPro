import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { flushCrisisQueue } from '../services/crisisQueue';
import { initDatabase, upsertCalendarLesson } from '../services/database/localDatabase';
import { AttendanceSyncWorker } from '../services/sync/attendance_sync_worker';
import { WebSocketClient } from '../services/sync/websocket_client';
import { useAuth } from './AuthContext';
import { useNetwork } from './NetworkContext';
import type {
  CalendarLesson,
  CalendarLessonUpdatedPayload,
  CrisisUpdatedPayload,
  SyncProblem,
  SyncState,
  SyncStatus,
} from '../types';

interface SyncContextValue {
  readonly syncState: SyncState;
  /** The lesson currently being taken. Set this from the lesson picker. */
  readonly activeLesson: CalendarLesson | null;
  /**
   * The active lesson's pupils are the copy this phone last saved, opened
   * because the gateway did not answer (services/roster.ts). A broadcast of
   * the lesson replaces them with the gateway's list, and this with false.
   */
  readonly activeLessonFromCache: boolean;
  /** The active lesson was opened from the list of open lessons: the register offers the way back to it. */
  readonly activeLessonFromList: boolean;
  readonly setActiveLesson: (
    lesson: CalendarLesson | null,
    options?: { readonly fromCache?: boolean; readonly fromList?: boolean },
  ) => void;
  /** Request an immediate sync cycle (e.g. after queuing new records). */
  readonly triggerManualSync: () => Promise<void>;
  /**
   * The last time the gateway said an alarm began or ended (Krisläge): the
   * roll call and the administration's view read their lists again when it
   * changes. It carries the alarm's id and a time and no names.
   */
  readonly crisisUpdate: CrisisUpdatedPayload | null;
  /** The lessons whose records the server refused for good (RECORDS_REFUSED). */
  readonly refusedLessons: () => Promise<
    Array<{ lessonId: string; subjectName: string | null; startTime: string | null; markedAt: string; count: number }>
  >;
  /** Forgets the refused records of these lessons, once the teacher has said so. */
  readonly discardRefused: (lessonIds: readonly string[]) => Promise<void>;
}

const SyncContext = createContext<SyncContextValue | null>(null);

/**
 * How often the roll call's queue is sent while the app runs, on top of every
 * tap, every return to the front and every return of the network. The screen
 * has a shorter timer of its own while it is open (hooks/useCrisis.ts).
 */
const CRISIS_FLUSH_MS = 15_000;

/**
 * Bootstraps the SQLite database, starts the background sync worker, and
 * opens the WebSocket connection once the teacher is authenticated.
 *
 * When a `calendar_lesson_updated` event arrives the active lesson state is
 * refreshed immediately — no manual reload required.
 */
export function SyncProvider({ children }: { readonly children: ReactNode }): React.JSX.Element {
  const { authState } = useAuth();
  const { networkState } = useNetwork();
  const online = networkState.isConnected && networkState.isInternetReachable;

  const [syncState, setSyncState] = useState<SyncState>({
    status: 'offline',
    lastSyncedAt: null,
    pendingCount: 0,
    problem: null,
  });
  const signedInAs = authState.isAuthenticated ? authState.teacherId : null;
  const [active, setActive] = useState<{
    lesson: CalendarLesson;
    fromCache: boolean;
    fromList: boolean;
    openedBy: string | null;
  } | null>(null);
  const setActiveLesson = useCallback(
    (lesson: CalendarLesson | null, options?: { readonly fromCache?: boolean; readonly fromList?: boolean }): void =>
      setActive(
        lesson
          ? { lesson, fromCache: options?.fromCache === true, fromList: options?.fromList === true, openedBy: signedInAs }
          : null,
      ),
    [signedInAs],
  );
  // An opened lesson is its opener's: whoever signs in next starts with none.
  const mine = active !== null && active.openedBy === signedInAs ? active : null;
  const [isDbReady, setIsDbReady] = useState(false);
  const [crisisUpdate, setCrisisUpdate] = useState<CrisisUpdatedPayload | null>(null);

  const workerRef = useRef<AttendanceSyncWorker | null>(null);
  const wsRef = useRef<WebSocketClient | null>(null);

  // ── Database initialisation (once) ──────────────────────────────────────
  useEffect(() => {
    void initDatabase().then(() => setIsDbReady(true));
  }, []);

  // ── Worker + WebSocket (only when authenticated and DB is ready) ─────────
  useEffect(() => {
    if (!isDbReady || !authState.isAuthenticated) return;

    const worker = new AttendanceSyncWorker(
      (status: SyncStatus, pendingCount: number, problem: SyncProblem | null) => {
        setSyncState((prev) => ({
          ...prev,
          status,
          pendingCount,
          problem,
          lastSyncedAt:
            status === 'connected' && pendingCount === 0
              ? new Date().toISOString()
              : prev.lastSyncedAt,
        }));
      },
    );

    const wsClient = new WebSocketClient(
      (payload: CalendarLessonUpdatedPayload) => {
        // Persist to SQLite cache and refresh UI state atomically.
        void upsertCalendarLesson(payload.updatedLesson).then(() => {
          setActive((prev) =>
            prev?.lesson.id === payload.lessonId
              ? { ...prev, lesson: payload.updatedLesson, fromCache: false }
              : prev,
          );
        });
      },
      (connected: boolean) => {
        setSyncState((prev) => ({
          ...prev,
          status: connected ? 'connected' : 'offline',
        }));
      },
      (payload: CrisisUpdatedPayload) => setCrisisUpdate(payload),
    );

    workerRef.current = worker;
    wsRef.current = wsClient;

    worker.start();
    void wsClient.connect();

    return () => {
      worker.stop();
      wsClient.disconnect();
      workerRef.current = null;
      wsRef.current = null;
    };
  }, [isDbReady, authState.isAuthenticated]);

  // ── The roll call's queue (Krisläge) ─────────────────────────────────────
  // Sent when the app starts, when it returns to the front, when the network
  // returns and on a timer; every tap sends it too (services/crisisQueue.ts).
  // The queue is the signed-in teacher's own, which flushCrisisQueue checks.
  useEffect(() => {
    if (!isDbReady || !authState.isAuthenticated) return;
    void flushCrisisQueue();
    const timer = setInterval(() => void flushCrisisQueue(), CRISIS_FLUSH_MS);
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') void flushCrisisQueue();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [isDbReady, authState.isAuthenticated]);

  useEffect(() => {
    if (isDbReady && authState.isAuthenticated && online) void flushCrisisQueue();
  }, [online, isDbReady, authState.isAuthenticated]);

  const triggerManualSync = useCallback(async (): Promise<void> => {
    if (workerRef.current) {
      await workerRef.current.runSyncCycle();
    }
  }, []);

  const refusedLessons = useCallback(
    async () => (workerRef.current ? workerRef.current.refusedLessons() : []),
    [],
  );

  const discardRefused = useCallback(async (lessonIds: readonly string[]): Promise<void> => {
    if (workerRef.current) {
      await workerRef.current.discardRefused(lessonIds);
    }
  }, []);

  return (
    <SyncContext.Provider
      value={{
        syncState,
        activeLesson: mine?.lesson ?? null,
        activeLessonFromCache: mine?.fromCache ?? false,
        activeLessonFromList: mine?.fromList ?? false,
        setActiveLesson,
        triggerManualSync,
        crisisUpdate,
        refusedLessons,
        discardRefused,
      }}
    >
      {children}
    </SyncContext.Provider>
  );
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error('useSync must be used inside <SyncProvider>');
  return ctx;
}
