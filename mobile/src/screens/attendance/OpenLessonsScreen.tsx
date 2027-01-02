import React, { useCallback, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, FlatList, Platform, RefreshControl, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { useSync } from '../../context/SyncContext';
import { formatDayHeading, formatTimeRange } from '../../i18n/format';
import type { MessageKey } from '../../i18n';
import { useColumnLayout } from '../../layout/responsive';
import { openLessonForAttendance } from '../../services/roster';
import { fetchOpenLessons, type OpenLesson, type OpenLessons } from '../../services/openLessons';
import { queuedLessonIds } from '../../services/queuedRegisters';

/** No lesson waiting to be sent. */
const NONE_WAITING: ReadonlySet<string> = new Set();

/**
 * Öppna lektioner: the teacher's lessons of the last 30 days that nobody has
 * saved a register for, oldest first, each opening its register (the web's
 * /teacher/reporting-rate). Reached from the schedule and from the reminder's
 * push, never a tab of its own.
 *
 * The list says, before the teacher starts, that a late mark tells the home
 * as a mark made in the lesson does. A lesson leaves the list once the gateway
 * has its marks, so the list is read again whenever it is seen. One whose
 * register is still waiting on this phone says so and does not open.
 */
export function OpenLessonsScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const { setActiveLesson } = useSync();
  const { authState } = useAuth();
  const router = useRouter();
  const { gutter } = useColumnLayout();

  /** Null until read; 'UNAVAILABLE' from a gateway without the route. */
  const [list, setList] = useState<OpenLessons | 'UNAVAILABLE' | null>(null);
  const [said, setSaid] = useState<MessageKey | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  /** The lessons whose register is saved on this phone and not yet sent. */
  const [waiting, setWaiting] = useState(NONE_WAITING);
  /** The newest read: an older answer arriving late never replaces it. */
  const newest = useRef(0);
  /** One lesson opens at a time: a second tap before the render is dropped. */
  const opening = useRef(false);

  const say = useCallback(
    (message: MessageKey): void => {
      setSaid(message);
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t(message));
    },
    [t],
  );

  /** True when the list shown is the one just read. */
  const load = useCallback(async (): Promise<boolean> => {
    const read = ++newest.current;
    try {
      // The queue first: a register sent between the two reads is then out of the list as well. Without a network
      // the queue is all there is to learn, and the list already shown says it.
      const queued = await queuedLessonIds(authState.teacherId);
      if (read !== newest.current) return false;
      setWaiting(queued);
      const answer = await fetchOpenLessons();
      if (read !== newest.current) return false;
      setList(answer ?? 'UNAVAILABLE');
      setSaid(null);
      return true;
    } catch {
      if (read === newest.current) {
        // An empty list is dropped: under a failure it would say that no lesson is missing its register.
        setList((shown) => (shown !== null && shown !== 'UNAVAILABLE' && shown.open.length === 0 ? null : shown));
        say('openLessons.loadFailed');
      }
      return false;
    } finally {
      if (read === newest.current) setLoading(false);
    }
  }, [say, authState.teacherId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const onRefresh = useCallback((): void => {
    setRefreshing(true);
    void load().finally(() => setRefreshing(false));
  }, [load]);

  /**
   * The press is seen: the words go, so that the same failure is said anew, and
   * the read shows as a pull does on the list, or as the spinner where there is none.
   */
  const retry = useCallback((): void => {
    setSaid(null);
    if (list === null) {
      setLoading(true);
      void load();
    } else {
      onRefresh();
    }
  }, [list, load, onRefresh]);

  const open = useCallback(
    async (lesson: OpenLesson): Promise<void> => {
      if (opening.current) return;
      opening.current = true;
      setOpeningId(lesson.lessonId);
      setSaid(null);
      try {
        // The list names no room: the register shows the dash.
        const opened = await openLessonForAttendance(
          {
            id: lesson.lessonId,
            startTime: lesson.startsAt,
            endTime: lesson.endsAt,
            subjectName: lesson.subjectName,
            roomName: t('common.noValue'),
          },
          load,
        );
        if (opened.kind === 'OPEN') {
          setActiveLesson(opened.lesson, { fromCache: opened.fromCache, fromList: true });
          router.push('/(app)/attendance');
        } else if (opened.message !== null) {
          say(opened.message);
        }
      } catch {
        // The roster arrived but could not be written to this phone.
        say('schedule.openError');
      } finally {
        opening.current = false;
        setOpeningId(null);
      }
    },
    [load, router, say, setActiveLesson, t],
  );

  const read = list !== null && list !== 'UNAVAILABLE' ? list : null;

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <View style={[styles.header, { paddingHorizontal: gutter }]}>
        <TouchableOpacity accessibilityRole="button" style={styles.back} onPress={() => router.navigate('/(app)/schedule')}>
          <Text style={styles.backText}>{`‹ ${t('openLessons.back')}`}</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle} accessibilityRole="header">
          {t('openLessons.title')}
        </Text>
        {read !== null ? <Text style={styles.intro}>{t('openLessons.intro', { count: read.openAfterDays })}</Text> : null}
        <Text style={styles.intro}>{t('openLessons.alerts')}</Text>
      </View>

      {/* In the tree before the words are, so that Android reads them out; iOS is told (say). */}
      <View accessibilityLiveRegion="polite" collapsable={false} style={{ paddingHorizontal: gutter }}>
        {said !== null ? <Text style={styles.error}>{t(said)}</Text> : null}
        {said === 'openLessons.loadFailed' ? (
          <TouchableOpacity accessibilityRole="button" style={styles.retry} onPress={retry}>
            <Text style={styles.backText}>{t('openLessons.retry')}</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={read === null ? [] : read.open}
          keyExtractor={(lesson) => lesson.lessonId}
          contentContainerStyle={[styles.list, { paddingHorizontal: gutter }]}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
          }
          renderItem={({ item }) => {
            const day = formatDayHeading(item.date, locale);
            const time = formatTimeRange(item.startsAt, item.endsAt);
            const queued = waiting.has(item.lessonId);
            const spoken = [
              queued ? item.subjectName : t('schedule.openA11y', { subject: item.subjectName }),
              day,
              time,
              item.groupName,
              item.overdue ? t('openLessons.overdue') : null,
              queued ? t('openLessons.queued') : null,
            ]
              .filter(Boolean)
              .join(', ');
            const body = (
              <View style={styles.cardBody}>
                <View style={styles.subjectRow}>
                  <Text style={styles.subject} numberOfLines={1}>
                    {item.subjectName}
                  </Text>
                  {item.overdue ? <Text style={styles.overdue}>{t('openLessons.overdue')}</Text> : null}
                </View>
                <Text style={styles.meta}>{`${day}  ·  ${time}`}</Text>
                <Text style={styles.meta} numberOfLines={1}>
                  {item.groupName}
                </Text>
                {queued ? <Text style={styles.queued}>{t('openLessons.queued')}</Text> : null}
              </View>
            );
            // Saved and waiting: read as one, and nothing to press.
            if (queued) {
              return (
                <View style={styles.card} accessible accessibilityLabel={spoken}>
                  {body}
                </View>
              );
            }
            return (
              <TouchableOpacity
                style={styles.card}
                onPress={() => void open(item)}
                disabled={openingId !== null}
                accessibilityRole="button"
                accessibilityLabel={spoken}
              >
                {body}
                {openingId === item.lessonId ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.chevron}>›</Text>}
              </TouchableOpacity>
            );
          }}
          ListEmptyComponent={
            list === 'UNAVAILABLE' ? (
              <View style={styles.center}>
                <Text style={styles.emptyBody}>{t('openLessons.unavailable')}</Text>
              </View>
            ) : read !== null ? (
              <View style={styles.center}>
                <Text style={styles.emptyTitle}>{t('openLessons.emptyTitle')}</Text>
                <Text style={styles.emptyBody}>{t('openLessons.emptyBody')}</Text>
              </View>
            ) : null
          }
        />
      )}
    </SafeAreaView>
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  center: { alignItems: 'center', paddingHorizontal: 36, paddingVertical: 60 },
  header: {
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: c.borderSubtle,
  },
  back: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  backText: { color: c.primary, fontWeight: '700' },
  headerTitle: { fontSize: 22, fontWeight: '700', color: c.text, marginBottom: 6 },
  intro: { fontSize: 13, color: c.textMuted, lineHeight: 19, marginTop: 4 },
  error: { fontSize: 13, color: c.danger, paddingTop: 10 },
  retry: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  list: { paddingTop: 12, paddingBottom: 24 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    padding: 14,
    borderRadius: 14,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.border,
    gap: 14,
  },
  cardBody: { flex: 1 },
  subjectRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 },
  subject: { flexShrink: 1, fontSize: 16, fontWeight: '600', color: c.text },
  overdue: { fontSize: 12, fontWeight: '700', color: c.warning },
  meta: { fontSize: 13, color: c.textMuted },
  queued: { fontSize: 13, color: c.text, marginTop: 4 },
  chevron: { fontSize: 24, color: c.textMuted, fontWeight: '300' },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: c.text, marginBottom: 8 },
  emptyBody: { fontSize: 14, color: c.textMuted, textAlign: 'center', lineHeight: 22 },
}));
