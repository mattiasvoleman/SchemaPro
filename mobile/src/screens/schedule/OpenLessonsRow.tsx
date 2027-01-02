import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { makeStyles } from '../../theme/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { seesOpenLessons } from '../../services/auth/appGate';
import { fetchOpenLessons } from '../../services/openLessons';
import { queuedLessonIds } from '../../services/queuedRegisters';

/** How many lessons wait for their register; null when there is nothing to say (not a teacher, or a gateway without the list). */
export type OpenCount = number | 'FAILED' | null;

/**
 * The count for the row at the top of the schedule, read whenever the schedule
 * is seen: a register saved since has then left it. One still waiting on this
 * phone to be sent is not counted.
 */
export function useOpenLessonCount(): { readonly count: OpenCount; readonly reload: () => void } {
  const { authState } = useAuth();
  const offered = seesOpenLessons(authState.role, authState.teaches);
  const [count, setCount] = useState<OpenCount>(null);
  /** The newest read: an older answer arriving late never replaces it. */
  const newest = useRef(0);

  const reload = useCallback((): void => {
    if (!offered) return;
    const read = ++newest.current;
    // The queue first, as the list reads it (OpenLessonsScreen).
    void queuedLessonIds(authState.teacherId)
      .then(async (queued) => {
        const answer = await fetchOpenLessons();
        if (read !== newest.current) return;
        setCount(answer === null ? null : answer.open.filter((lesson) => !queued.has(lesson.lessonId)).length);
      })
      .catch(() => {
        if (read === newest.current) setCount('FAILED');
      });
  }, [offered, authState.teacherId]);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload]),
  );

  return { count: offered ? count : null, reload };
}

/**
 * "N lektioner saknar närvaro", opening the list. A read that failed says so
 * and offers another try, and the schedule is shown either way.
 */
export function OpenLessonsRow({ count, onRetry, gutter }: { readonly count: OpenCount; readonly onRetry: () => void; readonly gutter: number }): React.JSX.Element {
  const styles = useStyles();
  const { t } = useI18n();
  const router = useRouter();
  const number = typeof count === 'number' && count > 0 ? count : null;

  // iOS has no live regions: a count that has changed is told. Android reads the region.
  const told = useRef<number | null>(null);
  useEffect(() => {
    if (typeof count !== 'number') return;
    if (Platform.OS === 'ios' && told.current !== null && told.current !== count && count > 0) {
      AccessibilityInfo.announceForAccessibility(t('openLessons.row', { count }));
    }
    told.current = count;
  }, [count, t]);

  return (
    <View accessibilityLiveRegion="polite" collapsable={false}>
      {number !== null ? (
        <TouchableOpacity
          accessibilityRole="button"
          style={[styles.row, { marginHorizontal: gutter }]}
          onPress={() => router.push('/(app)/open-lessons')}
        >
          <Text style={styles.rowText}>{t('openLessons.row', { count: number })}</Text>
          <Text style={styles.chevron}>›</Text>
        </TouchableOpacity>
      ) : null}
      {count === 'FAILED' ? (
        <View style={[styles.failed, { paddingHorizontal: gutter }]}>
          <Text style={styles.failedText}>{t('openLessons.loadFailed')}</Text>
          <TouchableOpacity accessibilityRole="button" style={styles.retry} onPress={onRetry}>
            <Text style={styles.retryText}>{t('openLessons.retry')}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    marginTop: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.warning,
    backgroundColor: c.surface,
  },
  rowText: { flex: 1, fontSize: 15, fontWeight: '700', color: c.text },
  chevron: { fontSize: 24, color: c.textMuted, fontWeight: '300' },
  failed: { alignItems: 'center', paddingTop: 10 },
  failedText: { fontSize: 13, color: c.danger, textAlign: 'center' },
  retry: { minHeight: 44, justifyContent: 'center' },
  retryText: { color: c.primary, fontWeight: '700' },
}));
