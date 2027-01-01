import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, AppState, Platform, RefreshControl, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { Column } from '../../layout/Column';
import { READABLE_MAX } from '../../layout/responsive';
import { useI18n } from '../../context/LocaleContext';
import { formatDate } from '../../i18n/format';
import { fetchChildren, scheduleChildren } from '../../services/children';
import { fetchChildAttendance, hasAbsence, type AttendanceMonth, type ChildAttendance } from '../../services/childAttendance';
import { AttendanceMonthCard } from '../family/AttendanceMonthCard';
import { SchoolContactCard } from '../../components/SchoolContactCard';
import type { ChildRow } from '../../types';
import { nameAmong, wholeNameAmong } from '../../utils/childName';

/*
 * One child's attendance for the guardian, opened from the Barn tab when the
 * school shows it (N1). The gateway decides what may be read and which lessons
 * are the child's; this draws its answer, and says why when there is nothing.
 *
 * NEVER A FIGURE WITHOUT ITS BASIS: a lesson nobody has reported is not a
 * lesson the child was at, so no line says "no absence" without saying how many
 * lessons are not reported, and a month the gateway gives no sum for gets none
 * here. Every mark is a word, never a colour alone.
 *
 * The answer lives in this screen's memory and nowhere else on the phone. It is
 * dropped when the screen is left, asked for again whenever it is looked at, and
 * a failed ask shows the failure and nothing kept from before.
 */

type Loaded =
  | { readonly kind: 'LOADING' }
  | { readonly kind: 'FAILED' }
  | { readonly kind: 'NO_CHILD' }
  | { readonly kind: 'READY'; readonly childId: string; readonly view: ChildAttendance };

/** The child asked for, else the first, as the web page: a link may be gone since it was chosen. */
const childOf = (rows: readonly ChildRow[], studentId: string | undefined): ChildRow | undefined =>
  rows.find((one) => one.id === studentId) ?? rows[0];

export function ChildAttendanceScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t } = useI18n();
  const router = useRouter();
  const { studentId } = useLocalSearchParams<{ studentId?: string }>();
  // The names only, and kept while an answer is fetched, so a chip stays under the finger (and the screen reader) that tapped it.
  const [children, setChildren] = useState<readonly ChildRow[]>([]);
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'LOADING' });
  const [refreshing, setRefreshing] = useState(false);
  // Only the latest ask is answered: the focus, the foreground and a pull can overlap.
  const asked = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    const mine = ++asked.current;
    let next: Loaded;
    try {
      const rows = scheduleChildren(await fetchChildren());
      if (mine !== asked.current) return;
      setChildren(rows);
      const child = childOf(rows, studentId);
      next = child === undefined ? { kind: 'NO_CHILD' } : { kind: 'READY', childId: child.id, view: await fetchChildAttendance(child.id) };
    } catch {
      // Nothing of what was shown before: the school may have stopped showing it, or the child come of age.
      next = { kind: 'FAILED' };
    }
    if (mine === asked.current) setLoaded(next);
  }, [studentId]);

  // Also run again when another child is chosen: the last one's answer goes first.
  useFocusEffect(
    useCallback(() => {
      void load();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') void load();
        // Nothing stays on screen while the app is away: what the school shows may have changed when it is back.
        else if (state === 'background') {
          asked.current += 1;
          setLoaded({ kind: 'LOADING' });
        }
      });
      return () => {
        subscription.remove();
        asked.current += 1;
        setLoaded({ kind: 'LOADING' });
      };
    }, [load]),
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  // Before the answer is in, a child the list does not have yet gets no name: the first child's would be the wrong one.
  const shown = children.find((child) => child.id === studentId) ?? (studentId === undefined || loaded.kind === 'READY' ? children[0] : undefined);
  // An answer is drawn under its own child's name alone, also in the render before the effect above has run.
  const answer: Loaded = loaded.kind === 'READY' && loaded.childId !== shown?.id ? { kind: 'LOADING' } : loaded;

  // A failure is said, not only shown. iOS has no live regions: it is told. Android reads the region the box appears in.
  const failed = answer.kind === 'FAILED';
  useEffect(() => {
    if (failed && Platform.OS === 'ios') {
      AccessibilityInfo.announceForAccessibility(`${t('childAttendance.loadFailed')}. ${t('childAttendance.loadFailedHint')}`);
    }
  }, [failed, t]);

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
        }
      >
        <Column max={READABLE_MAX}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="link" style={styles.link} onPress={() => router.navigate('/(guardian)/children')}>
              <Text style={styles.linkText}>{t('childAttendance.back')}</Text>
            </TouchableOpacity>
            <Text accessibilityRole="header" style={styles.title}>
              {t('childAttendance.title')}
            </Text>
            {shown ? <Text style={styles.muted}>{wholeNameAmong(shown, children)}</Text> : null}
          </View>
          {shown && children.length > 1 ? (
            <View style={styles.chipRow}>
              {children.map((child) => (
                <TouchableOpacity
                  key={child.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: child.id === shown.id }}
                  onPress={() => router.setParams({ studentId: child.id })}
                  style={[styles.chip, child.id === shown.id && styles.chipActive]}
                >
                  <Text style={[styles.chipText, child.id === shown.id && styles.chipTextActive]}>
                    {nameAmong(child, children)}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : null}
          {/* In the tree before a failure is: a region that appears with its words is not read out. */}
          <View accessibilityLiveRegion="polite" collapsable={false}>
            {answer.kind === 'FAILED' ? <Notice alert title={t('childAttendance.loadFailed')} body={t('childAttendance.loadFailedHint')} /> : null}
          </View>
          {answer.kind === 'LOADING' ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={colors.primary} accessibilityLabel={t('childAttendance.loading')} />
            </View>
          ) : answer.kind === 'FAILED' ? (
            <TouchableOpacity
              accessibilityRole="button"
              style={styles.button}
              onPress={() => {
                setLoaded({ kind: 'LOADING' });
                void load();
              }}
            >
              <Text style={styles.buttonText}>{t('childAttendance.retry')}</Text>
            </TouchableOpacity>
          ) : answer.kind === 'NO_CHILD' || shown === undefined ? (
            <Notice title={t('childAttendance.noChildren.title')} body={t('childAttendance.noChildren.body')} />
          ) : (
            <Answer key={shown.id} view={answer.view} name={nameAmong(shown, children)} />
          )}
          {/* The screen says "kontakta skolan" in three places. */}
          <SchoolContactCard />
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

/** Drawn keyed by the child, so a month opened for one is not open for the next. */
function Answer({ view, name }: { readonly view: ChildAttendance; readonly name: string }): React.JSX.Element {
  const styles = useStyles();
  const { t, locale } = useI18n();
  if (view.state === 'NOT_SHARED') {
    return <Notice title={t('childAttendance.notShared.title')} body={t('childAttendance.notShared.body', { name })} />;
  }
  if (view.state === 'OF_AGE') {
    return <Notice title={t('childAttendance.ofAge.title', { name })} body={t('childAttendance.ofAge.body')} />;
  }
  if (view.from === null || view.to === null) {
    return <Notice title={t('childAttendance.noYear.title')} body={t('childAttendance.noYear.body')} />;
  }
  const from = formatDate(view.from, locale);
  return (
    <>
      <View style={styles.about}>
        <Text style={styles.strong}>{t('childAttendance.year', { year: view.yearName ?? '', from, to: formatDate(view.to, locale) })}</Text>
        {view.cutByRetention ? <Text style={styles.muted}>{t('childAttendance.retention', { date: from })}</Text> : null}
        <Text style={styles.muted}>{t('childAttendance.knownNote')}</Text>
        <Text style={styles.muted}>{t('childAttendance.lateNote')}</Text>
        <Text style={styles.muted}>{t('childAttendance.wrongNote')}</Text>
      </View>
      {view.months.length === 0 ? (
        <Notice title={t('childAttendance.empty.title')} body={t('childAttendance.empty.body', { name })} />
      ) : (
        view.months.map((month, index) => <AttendanceMonthCard key={month.month} month={month} open={index === 0} basis={<Basis month={month} />} />)
      )}
    </>
  );
}

/** What the month's figures rest on: how many of its lessons nobody has reported. */
function Basis({ month }: { readonly month: AttendanceMonth }): React.JSX.Element {
  const styles = useStyles();
  const { t } = useI18n();
  const share =
    month.unreported === 0
      ? t('childAttendance.basis.allReported', { count: month.lessons })
      : month.lessons === 1
        ? t('childAttendance.basis.unreportedOnly')
        : t('childAttendance.basis.unreported', { count: month.unreported, lessons: month.lessons });
  const basis =
    month.lessons === 0
      ? t('childAttendance.basis.nothingYet')
      : [hasAbsence(month) ? null : t('childAttendance.basis.noAbsence'), share, month.sums === null ? t('childAttendance.basis.noSum') : null]
          .filter((sentence) => sentence !== null)
          .join(' ');
  return <Text style={styles.muted}>{basis}</Text>;
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  center: { padding: 32, alignItems: 'center' },
  header: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 8 },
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
  strong: { color: c.text, fontSize: 14, fontWeight: '600' },
  muted: { color: c.textMuted, fontSize: 13 },
  link: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: { color: c.text, fontWeight: '600', textDecorationLine: 'underline' },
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
