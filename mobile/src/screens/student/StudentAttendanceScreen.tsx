import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, Platform, RefreshControl, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { Column } from '../../layout/Column';
import { READABLE_MAX } from '../../layout/responsive';
import { useI18n } from '../../context/LocaleContext';
import { formatDate } from '../../i18n/format';
import { attendedIn, fetchOwnAttendanceYear, type OwnAttendanceYear } from '../../services/ownAttendance';
import { ApiError } from '../../services/api';
import { AttendanceMonthCard } from '../family/AttendanceMonthCard';

/**
 * The signed-in pupil's own attendance, a läsår at a time, as the web page (/student/attendance).
 *
 * NEVER A FIGURE WITHOUT ITS BASIS: the answer holds the lessons somebody has marked the pupil on. One nobody has marked
 * is neither presence nor absence, and how many those are is not in it, so the screen says what it counts.
 *
 * The answer lives in this screen's memory and nowhere else on the phone. It is asked for again whenever the screen is
 * looked at; when that fails, what was read stands, said to be the last.
 */

type Loaded = { readonly kind: 'LOADING' } | { readonly kind: 'FAILED'; readonly gone: boolean } | { readonly kind: 'READY'; readonly view: OwnAttendanceYear; readonly stale?: boolean };

export function StudentAttendanceScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t } = useI18n();
  // The läsår asked for; null is today's.
  const [yearId, setYearId] = useState<string | null>(null);
  // Kept while another läsår is fetched, and when it could not be: the chip stays under the finger that tapped it.
  const [years, setYears] = useState<OwnAttendanceYear['years']>([]);
  const [shownId, setShownId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'LOADING' });
  const [refreshing, setRefreshing] = useState(false);
  // Only the latest ask is answered: the focus, the foreground, a pull and a choice can overlap.
  const asked = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const mine = ++asked.current;
    let next: Loaded;
    try {
      next = { kind: 'READY', view: await fetchOwnAttendanceYear(yearId) };
    } catch (error) {
      next = { kind: 'FAILED', gone: error instanceof ApiError && error.status === 404 };
    }
    if (mine !== asked.current) return;
    if (next.kind === 'READY') {
      setYears(next.view.years);
      setShownId(next.view.year?.id ?? null);
    }
    // A läsår chosen starts from LOADING, so what is on the screen is the one asked for.
    setLoaded((now) => (next.kind === 'FAILED' && now.kind === 'READY' ? { ...now, stale: true } : next));
  }, [yearId]);

  useFocusEffect(
    useCallback(() => {
      void load();
      // A teacher may have corrected a lesson while the app was away.
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') void load();
      });
      return () => {
        subscription.remove();
        asked.current += 1;
      };
    }, [load]),
  );

  const choose = (id: string): void => {
    if (id === shownId) return;
    setShownId(id);
    setLoaded({ kind: 'LOADING' });
    setYearId(id);
  };

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  // A failure is said, not only shown. iOS has no live regions: it is told. Android reads the region the box appears in.
  const failed = loaded.kind === 'FAILED';
  const stale = loaded.kind === 'READY' && loaded.stale === true;
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    if (failed) AccessibilityInfo.announceForAccessibility(`${t('studentAttendance.loadFailed')}. ${t('studentAttendance.loadFailedHint')}`);
    if (stale) AccessibilityInfo.announceForAccessibility(t('studentAttendance.refreshFailed'));
  }, [failed, stale, t]);

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
        }
      >
        <Column max={READABLE_MAX}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>
              {t('studentAttendance.title')}
            </Text>
            <Text style={styles.muted}>{t('studentAttendance.subtitle')}</Text>
          </View>
          {years.length > 1 ? (
            <View style={styles.chipRow}>
              {years.map((year) => (
                <TouchableOpacity
                  key={year.id}
                  accessibilityRole="button"
                  accessibilityLabel={t('studentAttendance.chooseYear', { year: year.name })}
                  accessibilityState={{ selected: year.id === shownId }}
                  onPress={() => choose(year.id)}
                  style={[styles.chip, year.id === shownId && styles.chipActive]}
                >
                  <Text style={[styles.chipText, year.id === shownId && styles.chipTextActive]}>{year.name}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : null}
          {/* In the tree before a failure is: a region that appears with its words is not read out. */}
          <View accessibilityLiveRegion="polite" collapsable={false}>
            {failed ? <Notice alert title={t('studentAttendance.loadFailed')} body={t('studentAttendance.loadFailedHint')} /> : null}
            {stale ? <Text style={[styles.muted, styles.about]}>{t('studentAttendance.refreshFailed')}</Text> : null}
          </View>
          {loaded.kind === 'LOADING' ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={colors.primary} accessibilityLabel={t('studentAttendance.loading')} />
            </View>
          ) : loaded.kind === 'FAILED' ? (
            <TouchableOpacity
              accessibilityRole="button"
              style={styles.button}
              onPress={() => {
                setLoaded({ kind: 'LOADING' });
                // The läsår chosen is no longer there to ask for: today's is, and asking follows from it.
                if (loaded.gone && yearId !== null) setYearId(null);
                else void load();
              }}
            >
              <Text style={styles.buttonText}>{t('studentAttendance.retry')}</Text>
            </TouchableOpacity>
          ) : (
            <Answer key={loaded.view.year?.id ?? 'none'} view={loaded.view} />
          )}
          <View style={styles.footerSpace} />
        </Column>
      </ScrollView>
    </SafeAreaView>
  );
}

/** `alert`: the box says something went wrong, and its title is that, not a heading. */
function Notice({ title, body, alert = false }: { readonly title: string; readonly body: string; readonly alert?: boolean }): React.JSX.Element {
  const styles = useStyles();
  return (
    <View style={styles.card}>
      <Text accessibilityRole={alert ? 'alert' : 'header'} style={styles.cardTitle}>
        {title}
      </Text>
      <Text style={styles.muted}>{body}</Text>
    </View>
  );
}

/** Drawn keyed by the läsår, so a month opened in one is not open in the next. */
function Answer({ view }: { readonly view: OwnAttendanceYear }): React.JSX.Element {
  const styles = useStyles();
  const { t, locale } = useI18n();
  // How far the school has purged, from the same answer as the marks: an empty läsår, or a rate over what is left of one, says why.
  const purged = view.purgedBefore ? t('studentAttendance.purged', { date: formatDate(view.purgedBefore, locale) }) : null;
  if (view.year === null) {
    return <Notice title={t('studentAttendance.noYearTitle')} body={[t('studentAttendance.noYear'), purged].filter(Boolean).join(' ')} />;
  }
  const { name, from, to } = view.year;
  return (
    <>
      <View style={styles.about}>
        <Text style={styles.strong}>
          {t('studentAttendance.year', { year: name, from: formatDate(from, locale), to: formatDate(to, locale) })}
        </Text>
        {purged ? <Text style={styles.muted}>{purged}</Text> : null}
      </View>
      {view.marked === 0 ? (
        <Notice title={t('studentAttendance.emptyTitle')} body={t('studentAttendance.empty')} />
      ) : (
        <>
          <View accessible style={styles.card}>
            <Text style={styles.muted}>{t('studentAttendance.rate')}</Text>
            <Text style={styles.rate}>{t('studentAttendance.percent', { percent: Math.round((100 * view.attended) / view.marked) })}</Text>
            <Text style={styles.muted}>{t('studentAttendance.rateDetail', { present: view.attended, count: view.marked })}</Text>
          </View>
          <View style={styles.about}>
            <Text style={styles.muted}>{t('studentAttendance.recordedNote')}</Text>
            <Text style={styles.muted}>{t('studentAttendance.lateNote')}</Text>
            <Text style={styles.muted}>{t('studentAttendance.wrongNote')}</Text>
          </View>
          {view.months.map((month, index) => (
            <AttendanceMonthCard
              key={month.month}
              month={month}
              open={index === 0}
              basis={<Text style={styles.muted}>{t('studentAttendance.month', { attended: attendedIn(month), count: month.lessons })}</Text>}
            />
          ))}
        </>
      )}
    </>
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  center: { padding: 32, alignItems: 'center' },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  title: { color: c.text, fontSize: 22, fontWeight: '700' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingBottom: 12 },
  chip: { minHeight: 44, justifyContent: 'center', borderColor: c.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 14 },
  chipActive: { backgroundColor: c.primary, borderColor: c.primary },
  chipText: { color: c.textMuted, fontSize: 13 },
  chipTextActive: { color: c.onPrimary, fontWeight: '600' },
  about: { paddingHorizontal: 16, paddingBottom: 12, gap: 4 },
  card: {
    backgroundColor: c.surface,
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginBottom: 12,
    gap: 6,
  },
  cardTitle: { color: c.text, fontSize: 16, fontWeight: '700' },
  rate: { color: c.text, fontSize: 22, fontWeight: '700' },
  strong: { color: c.text, fontSize: 14, fontWeight: '600' },
  muted: { color: c.textMuted, fontSize: 13 },
  button: {
    minHeight: 44,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: c.primary,
    borderRadius: 10,
    marginHorizontal: 16,
  },
  buttonText: { color: c.onPrimary, fontWeight: '700' },
  footerSpace: { height: 32 },
}));
