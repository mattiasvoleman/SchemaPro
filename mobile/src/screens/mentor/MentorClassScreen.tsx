import React, { useCallback, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, FlatList, Platform, RefreshControl, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { useI18n } from '../../context/LocaleContext';
import type { MessageKey } from '../../i18n';
import { useColumnLayout } from '../../layout/responsive';
import { ApiError } from '../../services/api';
import { fetchMentees, type Mentee } from '../../services/callHome';
import { noNetwork } from '../../services/network/deviceOffline';
import { CallHomeSheet } from '../attendance/CallHomeSheet';

/** A list not answered by then is a network that is not there. */
export const MENTEES_TIMEOUT_MS = 8_000;

/** Why the list could not be read, in the words the reader can act on. */
async function failureOf(error: unknown): Promise<MessageKey> {
  // No token is also how a phone past its session's hour answers without a network (services/supabase.ts).
  if (error instanceof ApiError && error.code !== 'NOT_AUTHENTICATED') return 'mentorClass.loadFailed';
  return (await noNetwork()) ? 'mentorClass.offline' : 'mentorClass.loadFailed';
}

/**
 * Min mentorsklass: the pupils the teacher is mentor of today, each with Ring
 * hem (the web's /teacher/mentorsklass). The list holds names and classes and
 * no number: those are asked pupil by pupil, on a press, in CallHomeSheet.
 * Reached from the schedule, never a tab of its own.
 */
export function MentorClassScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t } = useI18n();
  const router = useRouter();
  const { gutter } = useColumnLayout();

  /** Null until read once. */
  const [pupils, setPupils] = useState<readonly Mentee[] | null>(null);
  const [said, setSaid] = useState<MessageKey | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [calling, setCalling] = useState<{ readonly id: string; readonly name: string } | null>(null);
  /** The newest read: an older answer arriving late never replaces it. */
  const newest = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const read = ++newest.current;
    const controller = new AbortController();
    const giveUp = setTimeout(() => controller.abort(), MENTEES_TIMEOUT_MS);
    try {
      const answer = await fetchMentees(controller.signal);
      if (read !== newest.current) return;
      setPupils(answer);
      setSaid(null);
    } catch (error) {
      const message = await failureOf(error);
      if (read !== newest.current) return;
      // The list already shown stays: it is names and classes, and the numbers are asked anew. An empty one is
      // dropped: under a failure it would say that the reader is nobody's mentor.
      setPupils((shown) => (shown !== null && shown.length === 0 ? null : shown));
      setSaid(message);
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t(message));
    } finally {
      clearTimeout(giveUp);
      if (read === newest.current) setLoading(false);
    }
  }, [t]);

  useFocusEffect(
    useCallback(() => {
      void load();
      // The numbers are for the press that asked for them: leaving the page, by a push tap too, puts them away.
      return () => setCalling(null);
    }, [load]),
  );

  const onRefresh = useCallback((): void => {
    setRefreshing(true);
    void load().finally(() => setRefreshing(false));
  }, [load]);

  /**
   * The press is seen: the words go, so that a new failure is said anew, and the
   * read shows as a pull does on the list, or as the spinner where there is none.
   */
  const retry = useCallback((): void => {
    setSaid(null);
    if (pupils === null) {
      setLoading(true);
      void load();
    } else {
      onRefresh();
    }
  }, [load, onRefresh, pupils]);

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <View style={[styles.header, { paddingHorizontal: gutter }]}>
        <TouchableOpacity accessibilityRole="button" style={styles.back} onPress={() => router.navigate('/(app)/schedule')}>
          <Text style={styles.backText}>{`‹ ${t('mentorClass.back')}`}</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle} accessibilityRole="header">
          {t('mentorClass.title')}
        </Text>
        <Text style={styles.intro}>{t('mentorClass.intro')}</Text>
      </View>

      {/* In the tree before the words are, so that Android reads them out; iOS is told (load). */}
      <View accessibilityLiveRegion="polite" collapsable={false} style={{ paddingHorizontal: gutter }}>
        {said !== null ? (
          <>
            <Text style={styles.error}>{t(said)}</Text>
            <TouchableOpacity accessibilityRole="button" style={styles.retry} onPress={retry}>
              <Text style={styles.backText}>{t('mentorClass.retry')}</Text>
            </TouchableOpacity>
          </>
        ) : null}
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={pupils ?? []}
          keyExtractor={(pupil) => pupil.id}
          contentContainerStyle={[styles.list, { paddingHorizontal: gutter }]}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
          }
          renderItem={({ item }) => {
            const name = `${item.firstName} ${item.lastName}`;
            return (
              <View style={styles.card}>
                {/* The name is no button: a press meant to scroll must not fetch a family's numbers. */}
                <View style={styles.who} accessible accessibilityLabel={item.className === null ? name : `${name}, ${item.className}`}>
                  <Text style={styles.name}>{name}</Text>
                  {item.className === null ? null : <Text style={styles.meta}>{item.className}</Text>}
                </View>
                <TouchableOpacity
                  style={styles.call}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('callHome.action')}, ${name}`}
                  onPress={() => setCalling({ id: item.id, name })}
                >
                  <Text style={styles.callText}>{t('callHome.action')}</Text>
                </TouchableOpacity>
              </View>
            );
          }}
          ListEmptyComponent={
            pupils === null ? null : (
              <View style={styles.center}>
                <Text style={styles.emptyTitle}>{t('mentorClass.empty')}</Text>
              </View>
            )
          }
        />
      )}
      {calling === null ? null : <CallHomeSheet pupil={calling} onClose={() => setCalling(null)} />}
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
  // The button drops under the name where the two do not fit side by side: a large text size, a narrow phone.
  card: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 8,
    marginBottom: 8,
    padding: 14,
    borderRadius: 14,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.border,
  },
  who: { flexGrow: 1, flexShrink: 1 },
  name: { fontSize: 16, fontWeight: '600', color: c.text },
  meta: { fontSize: 13, color: c.textMuted },
  call: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: c.border,
  },
  callText: { fontSize: 14, fontWeight: '700', color: c.primary },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: c.text, textAlign: 'center' },
}));
