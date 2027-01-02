import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  BackHandler,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { FlashList } from '@shopify/flash-list';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { useSync } from '../../context/SyncContext';
import { formatDateTime, formatDayHeading, formatTimeRange, localDate } from '../../i18n/format';
import type { Translate } from '../../i18n';
import { useBiometrics } from '../../hooks/useBiometrics';
import { useOfflineAttendance } from '../../hooks/useOfflineAttendance';
import { getStudentsByIds } from '../../services/database/localDatabase';
import { fetchPrefill, type Prefill } from '../../services/registerPrefill';
import type { AttendanceStatus, Student, SyncProblem, SyncStatus } from '../../types';
import { DISABLED_OPACITY, type Tone } from '../../theme/tokens';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { FORM_MAX, REGISTER_MAX, useColumnLayout, widthClass } from '../../layout/responsive';
import { CallHomeSheet } from './CallHomeSheet';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

/** A pupil and the mark to save for them. */
type Mark = readonly [studentId: string, status: AttendanceStatus];

interface StudentAttendanceItem {
  readonly student: Student;
  readonly status: AttendanceStatus | null;
  /** An absence reported before the lesson covers it. */
  readonly reported: boolean;
}

/** The marks of a lesson nothing has been marked on. */
const NO_MARKS: ReadonlyMap<string, AttendanceStatus> = new Map();

/** No lesson saved from the screen yet. */
const NONE_SAVED: ReadonlySet<string> = new Set();

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

const STATUS_OPTIONS = ['present', 'absent', 'late', 'excused'] as const satisfies readonly AttendanceStatus[];

/** One meaning per colour, as the web's ATTENDANCE_STATUS_VARIANT: excused is information. */
const STATUS_TONE: Record<AttendanceStatus, Tone> = {
  present: 'success',
  absent: 'danger',
  late: 'warning',
  excused: 'neutral',
};

type SyncConfig = {
  readonly tone: Tone;
  readonly dotChar: string;
};

// The words are the catalogue's (attendance.sync.*); only tone and glyph here.
const SYNC_STATUS_CONFIG: Record<SyncStatus, SyncConfig> = {
  connected: { tone: 'success', dotChar: '●' },
  offline:   { tone: 'warning', dotChar: '◌' },
  syncing:   { tone: 'neutral', dotChar: '↻' },
  error:     { tone: 'danger', dotChar: '✕' },
};

/** The banner's line: the status, what is waiting, and what went wrong. */
export function syncBannerText(t: Translate, status: SyncStatus, pendingCount: number, problem: SyncProblem | null): string {
  const parts = [t(`attendance.sync.${status}`)];
  if (pendingCount > 0) parts.push(t('attendance.pending', { count: pendingCount }));
  if (problem?.code === 'SESSION_EXPIRED') parts.push(t('attendance.syncErrors.SESSION_EXPIRED'));
  if (problem?.code === 'RECORDS_FAILED') parts.push(t('attendance.syncErrors.RECORDS_FAILED', { count: problem.count }));
  if (problem?.code === 'RECORDS_REFUSED') parts.push(t('attendance.syncErrors.RECORDS_REFUSED', { count: problem.count }));
  return parts.join(' · ');
}

// ─────────────────────────────────────────────────────────────────────────────
// Sub-components
// ─────────────────────────────────────────────────────────────────────────────

interface SyncBannerProps {
  readonly status: SyncStatus;
  readonly pendingCount: number;
  readonly problem: SyncProblem | null;
}

/**
 * The refused lessons, named, and what the teacher can do: look at the
 * register on the web (or ask an administrator, when the lesson is gone or no
 * longer theirs), then discard them from this phone. Nothing else ever clears
 * them, since the server will never take them.
 */
function useRefusedPrompt() {
  const { t, locale } = useI18n();
  const { refusedLessons, discardRefused } = useSync();
  return useCallback(async (): Promise<void> => {
    const lessons = await refusedLessons();
    const named = lessons
      .map((lesson) =>
        t('attendance.refused.lesson', {
          lesson: lesson.subjectName && lesson.startTime
            ? `${lesson.subjectName} ${formatDateTime(lesson.startTime, locale)}`
            : t('attendance.refused.unknownLesson', { marked: formatDateTime(lesson.markedAt, locale) }),
          count: lesson.count,
        }),
      )
      .join('\n');
    Alert.alert(t('attendance.refused.title'), t('attendance.refused.body', { lessons: named }), [
      { text: t('attendance.refused.keep'), style: 'cancel' },
      {
        text: t('attendance.refused.discard'),
        style: 'destructive',
        onPress: () => void discardRefused(lessons.map((lesson) => lesson.lessonId)),
      },
    ]);
  }, [t, locale, refusedLessons, discardRefused]);
}

function SyncBanner({ status, pendingCount, problem }: SyncBannerProps): React.JSX.Element {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const styles = useStyles();
  const cfg = SYNC_STATUS_CONFIG[status];
  const promptRefused = useRefusedPrompt();
  // The tone is the tint, the edge and the glyph; the words stay in the
  // running ink (DESIGN.md, The Ink Stays Foreground Rule).
  const ground = { backgroundColor: colors.toneTint[cfg.tone], borderBottomColor: colors[cfg.tone] };
  const glyph = { color: colors[cfg.tone] };

  if (problem?.code === 'RECORDS_REFUSED') {
    return (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityHint={t('attendance.refused.hint')}
        onPress={() => void promptRefused()}
        style={[styles.banner, ground]}
      >
        <Text style={[styles.bannerDot, glyph]}>{cfg.dotChar}</Text>
        <Text style={styles.bannerText} numberOfLines={3}>
          {syncBannerText(t, status, pendingCount, problem)}
        </Text>
      </TouchableOpacity>
    );
  }

  return (
    <View
      style={[styles.banner, ground]}
    >
      <Text style={[styles.bannerDot, glyph]}>{cfg.dotChar}</Text>
      <Text style={styles.bannerText} numberOfLines={problem ? 3 : 1}>
        {syncBannerText(t, status, pendingCount, problem)}
      </Text>
    </View>
  );
}

interface StudentRowProps {
  readonly item: StudentAttendanceItem;
  readonly onStatusChange: (studentId: string, status: AttendanceStatus) => void;
  /** 44 pt buttons where there is room (Apple's minimum target); the phone keeps 38. */
  readonly large: boolean;
  /** Ring hem, on a lesson of today: the name is the button. Absent, the row is only read. */
  readonly onCall?: (pupil: { readonly id: string; readonly name: string }) => void;
}

function StudentRow({ item, onStatusChange, large, onCall }: StudentRowProps): React.JSX.Element {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const styles = useStyles();
  return (
    <View style={styles.row}>
      {onCall ? (
        <TouchableOpacity
          style={[styles.rowWho, styles.rowCall]}
          accessibilityRole="button"
          accessibilityLabel={[item.student.displayName, item.reported ? t('attendance.reportedAbsent') : null, t('callHome.action')]
            .filter(Boolean)
            .join(', ')}
          onPress={() => onCall({ id: item.student.id, name: item.student.displayName })}
        >
          <Text style={styles.rowName} numberOfLines={1}>
            {item.student.displayName}
          </Text>
          {item.reported ? <Text style={styles.rowReported}>{t('attendance.reportedAbsent')}</Text> : null}
          <Text style={styles.rowCallText}>{t('callHome.action')}</Text>
        </TouchableOpacity>
      ) : (
        /* Read as one where there is a reason to hear with the name. */
        <View
          style={styles.rowWho}
          accessible={item.reported}
          accessibilityLabel={item.reported ? `${item.student.displayName}, ${t('attendance.reportedAbsent')}` : undefined}
        >
          <Text style={styles.rowName} numberOfLines={1}>
            {item.student.displayName}
          </Text>
          {item.reported ? <Text style={styles.rowReported}>{t('attendance.reportedAbsent')}</Text> : null}
        </View>
      )}
      <View style={styles.rowButtons}>
        {STATUS_OPTIONS.map((s) => {
          const isActive = item.status === s;
          return (
            <TouchableOpacity
              key={s}
              style={[
                styles.statusBtn,
                large && styles.statusBtnLarge,
                isActive && { backgroundColor: colors[STATUS_TONE[s]], borderColor: colors[STATUS_TONE[s]] },
              ]}
              onPress={() => onStatusChange(item.student.id, s)}
              accessibilityRole="button"
              accessibilityLabel={t('attendance.markA11y', {
                name: item.student.displayName,
                status: t(`attendance.statusName.${s}`),
              })}
              accessibilityState={{ selected: isActive }}
            >
              <Text style={[styles.statusBtnLabel, isActive && styles.statusBtnLabelActive]}>
                {t(`attendance.statusLetter.${s}`)}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Screen
// ─────────────────────────────────────────────────────────────────────────────

/**
 * AttendanceScreen — the primary teacher interface for recording attendance.
 *
 * Architecture:
 *  - Student list is rendered with FlashList for 60 fps at any roster size.
 *  - All state changes write to the local SQLite queue (offline-safe).
 *  - FaceID / TouchID is required immediately before submitting.
 *  - The sync banner reflects live connection state from SyncContext.
 *  - The marks belong to their lesson: opening another starts from its own.
 *    A pupil whose absence was reported is marked Giltig where nobody has
 *    registered the lesson, and says why (services/registerPrefill.ts); a mark
 *    the teacher has made is never written over by that answer.
 *  - Every pupil on the list is marked before saving, except in a lesson of an
 *    earlier day: the list is today's, so one of them may have joined since.
 *  - A register opened from the list of open lessons leads back to it.
 */
export function AttendanceScreen(): React.JSX.Element {
  const { activeLesson, activeLessonFromCache, activeLessonFromList, syncState, triggerManualSync } = useSync();
  const router = useRouter();
  const { authState } = useAuth();
  const { t, locale } = useI18n();
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { authenticate, isAuthenticating } = useBiometrics();
  const { enqueue, isSubmitting } = useOfflineAttendance();

  const [students, setStudents] = useState<Student[]>([]);
  const [isLoadingRoster, setIsLoadingRoster] = useState(false);
  /** The marks made and not yet saved, by lesson. */
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ReadonlyMap<string, AttendanceStatus>>>(new Map());
  const [prefill, setPrefill] = useState<{ readonly lessonId: string; readonly value: Prefill } | null>(null);
  const [isBiometricPending, setIsBiometricPending] = useState(false);
  /** The lessons saved from this screen: nothing is filled in on one. */
  const [saved, setSaved] = useState(NONE_SAVED);
  const lessonId = activeLesson?.id;
  const own = (lessonId !== undefined && drafts.get(lessonId)) || NO_MARKS;
  const answered = prefill !== null && prefill.lessonId === lessonId ? prefill.value : null;
  /**
   * The marks shown and saved: the teacher's own, and under them Giltig for what the latest answer fills in.
   * Derived, never written into the draft: a report taken back, or a register saved by somebody else since,
   * takes the app's mark away again on the next answer.
   */
  const attendanceMap = useMemo<ReadonlyMap<string, AttendanceStatus>>(() => {
    if (lessonId === undefined || saved.has(lessonId) || answered === null || answered.fill.length === 0) return own;
    return new Map<string, AttendanceStatus>([...answered.fill.map((id) => [id, 'excused'] as const), ...own]);
  }, [lessonId, own, answered, saved]);

  // Load students from the local cache whenever the active lesson changes.
  useEffect(() => {
    if (!activeLesson) {
      setStudents([]);
      setDrafts(new Map());
      setPrefill(null);
      return;
    }

    setIsLoadingRoster(true);
    void getStudentsByIds(activeLesson.studentIds).then((fetched) => {
      setStudents(fetched);
      setIsLoadingRoster(false);
    });
  }, [activeLesson]);

  // Anmäld frånvaro, asked of the gateway each time a lesson is opened; one for a lesson no longer shown is dropped.
  useEffect(() => {
    const teacherId = authState.teacherId;
    if (!activeLesson || !teacherId) return undefined;
    const opened = activeLesson.id;
    let current = true;
    // An earlier answer says nothing about this opening: it is put away until the new one is here.
    setPrefill(null);
    void fetchPrefill(opened, teacherId).then((value) => {
      if (!current) return;
      setPrefill({ lessonId: opened, value });
      if (value.unread && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t('attendance.reportedUnread'));
    });
    return () => {
      current = false;
    };
  }, [activeLesson, authState.teacherId, t]);

  const listData = useMemo<StudentAttendanceItem[]>(
    () =>
      students.map((student) => ({
        student,
        status: attendanceMap.get(student.id) ?? null,
        reported: answered?.reported.has(student.id) ?? false,
      })),
    [students, attendanceMap, answered],
  );

  /** How many of the pupils on the list are marked: a mark for nobody on it counts for nothing and is not sent. */
  const recorded = students.filter((student) => attendanceMap.has(student.id)).length;
  /** A lesson of an earlier day: one of the pupils on today's list may have joined the group since it was held. */
  const past = activeLesson !== null && localDate(new Date(activeLesson.startTime)) < localDate();
  /** Ring hem is for today's lessons; the gateway decides, by the school's own day. */
  const today = activeLesson !== null && localDate(new Date(activeLesson.startTime)) === localDate();
  /** The pupil whose home the teacher is about to ring, on the lesson it was asked from. */
  const [calling, setCalling] = useState<{ readonly lessonId: string; readonly id: string; readonly name: string } | null>(null);
  const call = useCallback(
    (pupil: { readonly id: string; readonly name: string }): void => {
      if (lessonId !== undefined) setCalling({ lessonId, ...pupil });
    },
    [lessonId],
  );

  /* Back from a register opened from the list of open lessons goes to the list, Android's button with it. */
  const toList = useCallback((): void => router.navigate('/(app)/open-lessons'), [router]);
  useFocusEffect(
    useCallback(() => {
      if (!activeLessonFromList) return undefined;
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        toList();
        return true;
      });
      return () => subscription.remove();
    }, [activeLessonFromList, toList]),
  );

  const handleStatusChange = useCallback(
    (studentId: string, status: AttendanceStatus): void => {
      if (lessonId === undefined) return;
      setDrafts((previous) => new Map(previous).set(lessonId, new Map(previous.get(lessonId)).set(studentId, status)));
    },
    [lessonId],
  );

  /** Verifies the teacher, and queues these marks as the register of the lesson. */
  const save = useCallback(async (marks: readonly Mark[]): Promise<void> => {
    if (!activeLesson || !authState.teacherId) return;

    // ── Biometric gate ──────────────────────────────────────────────────────
    setIsBiometricPending(true);
    const verified = await authenticate({
      reason: t('attendance.biometricReason'),
      cancelLabel: t('common.cancel'),
    });
    setIsBiometricPending(false);

    if (!verified) {
      Alert.alert(t('attendance.authRequiredTitle'), t('attendance.authRequiredBody'));
      return;
    }

    // ── Write to local queue ────────────────────────────────────────────────
    try {
      const teacherId = authState.teacherId;
      await Promise.all(marks.map(([studentId, status]) => enqueue(activeLesson.id, studentId, status, teacherId)));

      // Immediately attempt to push the queue if online.
      await triggerManualSync();

      Alert.alert(t('attendance.submittedTitle'), t('attendance.submittedBody'));
      setSaved((previous) => new Set(previous).add(activeLesson.id));
      setDrafts((previous) => {
        const next = new Map(previous);
        next.delete(activeLesson.id);
        return next;
      });
    } catch {
      Alert.alert(t('attendance.errorTitle'), t('attendance.submitFailed'));
    }
  }, [activeLesson, authState.teacherId, authenticate, enqueue, triggerManualSync, t]);

  /**
   * Saves what is marked. Unmarked pupils stop it, except in a lesson of an earlier day, where the teacher is asked
   * and they are left out: at least one pupil is marked.
   */
  const handleSubmit = useCallback(async (): Promise<void> => {
    const marks = students.flatMap((student): Mark[] => {
      const status = attendanceMap.get(student.id);
      return status === undefined ? [] : [[student.id, status]];
    });
    const unmarked = students.length - marks.length;
    if (unmarked > 0 && (!past || marks.length === 0)) {
      Alert.alert(t('attendance.incompleteTitle'), t('attendance.incompleteBody', { count: unmarked }));
      return;
    }
    if (unmarked > 0) {
      Alert.alert(t('attendance.unmarkedTitle'), t('attendance.unmarkedBody', { count: unmarked }), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('attendance.saveAnyway'), onPress: () => void save(marks) },
      ]);
      return;
    }
    await save(marks);
  }, [students, attendanceMap, past, save, t]);

  const { width } = useWindowDimensions();
  const large = widthClass(width) !== 'compact';
  const { gutter } = useColumnLayout(REGISTER_MAX);
  const renderItem = useCallback(
    ({ item }: { item: StudentAttendanceItem }): React.JSX.Element => (
      <StudentRow item={item} onStatusChange={handleStatusChange} large={large} {...(today ? { onCall: call } : {})} />
    ),
    [handleStatusChange, large, today, call],
  );

  const keyExtractor = useCallback(
    (item: StudentAttendanceItem): string => item.student.id,
    [],
  );

  const isBusy = isLoadingRoster || isSubmitting || isAuthenticating || isBiometricPending;
  const canSave = students.length > 0 && (past ? recorded > 0 : recorded === students.length);

  // ── Empty / no-lesson state ─────────────────────────────────────────────
  if (!activeLesson) {
    return (
      <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
        <SyncBanner
          status={syncState.status}
          pendingCount={syncState.pendingCount}
          problem={syncState.problem}
        />
        <View style={styles.emptyState}>
          <Text style={styles.emptyTitle}>{t('attendance.noLessonTitle')}</Text>
          <Text style={styles.emptySubtitle}>{t('attendance.noLessonBody')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      {/* ── Status Banner ──────────────────────────────────────────────── */}
      <SyncBanner
        status={syncState.status}
        pendingCount={syncState.pendingCount}
        problem={syncState.problem}
      />

      {/* ── Lesson Header ──────────────────────────────────────────────── */}
      <View style={[styles.header, { paddingHorizontal: gutter }]}>
        {activeLessonFromList ? (
          <TouchableOpacity accessibilityRole="button" style={styles.listButton} onPress={toList}>
            <Text style={styles.logButtonText}>{`‹ ${t('openLessons.title')}`}</Text>
          </TouchableOpacity>
        ) : null}
        <Text style={styles.headerSubject}>{activeLesson.subjectName}</Text>
        <Text style={styles.headerMeta}>
          {[
            // A lesson of another day says which: one opened from the list of open lessons.
            localDate(new Date(activeLesson.startTime)) === localDate() ? null : formatDayHeading(localDate(new Date(activeLesson.startTime)), locale),
            activeLesson.roomName,
            formatTimeRange(activeLesson.startTime, activeLesson.endTime),
          ]
            .filter(Boolean)
            .join('  ·  ')}
        </Text>
        <Text style={styles.headerProgress}>
          {t('attendance.recorded', { done: recorded, total: students.length })}
        </Text>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.logButton}
          onPress={() => router.push({ pathname: '/(app)/lesson-log', params: { id: activeLesson.id } })}
        >
          <Text style={styles.logButtonText}>{t('lessonLog.title')}</Text>
        </TouchableOpacity>
        {activeLessonFromCache && (
          <Text style={styles.headerCached}>{t('attendance.cachedList')}</Text>
        )}
        <View accessibilityLiveRegion="polite" collapsable={false}>
          {answered?.unread === true ? <Text style={styles.headerCached}>{t('attendance.reportedUnread')}</Text> : null}
        </View>
      </View>

      {/* ── Loading overlay ────────────────────────────────────────────── */}
      {isBusy && (
        <View style={styles.loadingOverlay} pointerEvents="none">
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      )}

      {/* ── Student list (FlashList for 60 fps) ────────────────────────── */}
      <FlashList
        data={listData}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        contentContainerStyle={{ paddingBottom: 110, paddingHorizontal: gutter }}
      />

      {calling !== null && calling.lessonId === lessonId ? <CallHomeSheet pupil={calling} onClose={() => setCalling(null)} /> : null}

      {/* ── Submit Footer ──────────────────────────────────────────────── */}
      <View style={styles.footer}>
        <View style={styles.footerColumn}>
          <TouchableOpacity
            style={[
              styles.submitBtn,
              (!canSave || isBusy) && styles.submitBtnDisabled,
            ]}
            onPress={() => { void handleSubmit(); }}
            disabled={!canSave || isBusy}
            accessibilityRole="button"
            accessibilityLabel={t('attendance.submitA11y')}
            accessibilityState={{ disabled: !canSave || isBusy }}
          >
            {isBiometricPending ? (
              <ActivityIndicator color={colors.onPrimary} />
            ) : (
              <Text style={styles.submitBtnText}>{t('attendance.submit')}</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Styles
// ─────────────────────────────────────────────────────────────────────────────

const useStyles = makeStyles((c) => ({
  container: {
    flex: 1,
    backgroundColor: c.background,
  },

  // Banner
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderBottomWidth: 1,
    gap: 8,
  },
  bannerDot: {
    fontSize: 13,
    fontWeight: '700',
  },
  bannerText: {
    color: c.text,
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },

  // Header
  header: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: c.borderSubtle,
  },
  headerSubject: {
    fontSize: 22,
    fontWeight: '700',
    color: c.text,
    marginBottom: 4,
  },
  headerMeta: {
    fontSize: 14,
    color: c.textMuted,
    marginBottom: 2,
  },
  headerProgress: {
    fontSize: 12,
    color: c.textMuted,
  },
  listButton: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  logButton: {
    alignSelf: 'flex-start',
    minHeight: 44,
    justifyContent: 'center',
    borderColor: c.primary,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    marginTop: 8,
  },
  logButtonText: { color: c.primary, fontWeight: '700' },
  headerCached: {
    fontSize: 12,
    color: c.warning,
    marginTop: 6,
  },

  // List row
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.borderSubtle,
  },
  rowWho: {
    flex: 1,
    marginRight: 12,
  },
  rowCall: { minHeight: 44, justifyContent: 'center' },
  rowCallText: { fontSize: 12, fontWeight: '700', color: c.primary, marginTop: 2 },
  rowName: {
    fontSize: 15,
    fontWeight: '500',
    color: c.text,
  },
  rowReported: {
    fontSize: 12,
    fontWeight: '700',
    color: c.warning,
    marginTop: 2,
  },
  rowButtons: {
    flexDirection: 'row',
    gap: 6,
  },
  statusBtn: {
    width: 38,
    height: 38,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.border,
  },
  statusBtnLarge: { width: 44, height: 44 },
  statusBtnLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: c.textMuted,
  },
  statusBtnLabelActive: {
    color: c.onTone,
  },

  // Empty state
  emptyState: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 36,
  },
  emptyTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: c.text,
    marginBottom: 10,
  },
  emptySubtitle: {
    maxWidth: FORM_MAX,
    fontSize: 14,
    color: c.textMuted,
    textAlign: 'center',
    lineHeight: 22,
  },

  // Loading overlay
  loadingOverlay: {
    // StyleSheet.absoluteFillObject was removed from the RN 0.86 types.
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: c.scrim,
    zIndex: 10,
  },

  // Footer
  footer: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 18,
    paddingBottom: 32,
    paddingTop: 12,
    backgroundColor: c.background,
    borderTopWidth: 1,
    borderTopColor: c.borderSubtle,
  },
  footerColumn: { width: '100%', maxWidth: FORM_MAX, alignSelf: 'center' },
  submitBtn: {
    backgroundColor: c.primary,
    paddingVertical: 17,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitBtnDisabled: {
    opacity: DISABLED_OPACITY,
  },
  submitBtnText: {
    color: c.onPrimary,
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
}));
