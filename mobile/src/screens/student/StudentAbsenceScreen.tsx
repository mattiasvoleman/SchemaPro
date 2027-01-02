import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { SchoolContactCard } from '../../components/SchoolContactCard';
import { schoolDate } from '../../i18n/format';
import { fetchAbsenceReports } from '../../services/absenceReports';
import { fetchFamilySchedule } from '../../services/familySchedule';
import { AbsenceReportForm } from '../family/AbsenceReportForm';
import { AbsenceReportList } from '../family/AbsenceReportList';
import { Column } from '../../layout/Column';
import { READABLE_MAX, TWO_COLUMN_MAX, sideBySide } from '../../layout/responsive';
import type { AbsenceReportRow } from '../../types';

/**
 * A pupil of age reports their own absence, opened from their schedule and not a tab of its own. The guardian's form and
 * list (screens/family), about the signed-in pupil alone: no child to choose and no name on a row. The gateway and the
 * database ask whether the pupil is of age; `ofAge` on the profile only decides what is offered here.
 *
 * What was reported lives in this screen's memory and nowhere else on the phone, and it is read again whenever the
 * screen is looked at. A failed read shows the failure and no list kept from before.
 */
export function StudentAbsenceScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { authState } = useAuth();
  const { t } = useI18n();
  const router = useRouter();
  const pupilId = authState.teacherId;
  const ofAge = authState.ofAge === true;
  // Today as the school last said it, with the pupil's week; undefined until it has, and the phone's own day then. A week
  // that could not be read leaves it: a day that has passed since is refused, while the phone's may be another day abroad.
  const [schoolToday, setSchoolToday] = useState<string | undefined>(undefined);
  // Null: not read, or the last read failed.
  const [reports, setReports] = useState<AbsenceReportRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const wide = sideBySide(useWindowDimensions().width);
  // Only the latest read is shown: the focus, the foreground and a pull can overlap.
  const asked = useRef(0);

  const load = useCallback(async (): Promise<void> => {
    if (!pupilId || !ofAge) return;
    const mine = ++asked.current;
    const [week, own] = await Promise.allSettled([fetchFamilySchedule(pupilId, null), fetchAbsenceReports()]);
    if (mine !== asked.current) return;
    if (week.status === 'fulfilled') setSchoolToday(week.value.today);
    setReports(own.status === 'fulfilled' ? own.value.filter((report) => report.studentId === pupilId) : null);
    setFailed(own.status === 'rejected');
    setIsLoading(false);
  }, [pupilId, ofAge]);

  useFocusEffect(
    useCallback(() => {
      void load();
      // The day may have turned while the app was away.
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') void load();
      });
      return () => subscription.remove();
    }, [load]),
  );

  const onRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await load();
    setIsRefreshing(false);
  }, [load]);

  /** True once the school's today has been read again: the form goes there. */
  const readToday = useCallback(async (): Promise<boolean> => {
    if (!pupilId) return false;
    try {
      setSchoolToday((await fetchFamilySchedule(pupilId, null)).today);
      return true;
    } catch {
      return false;
    }
  }, [pupilId]);

  const todayFor = useCallback((): string => schoolDate(schoolToday), [schoolToday]);
  const toLeave = useCallback(() => router.push('/(student)/leave'), [router]);

  // A failure is said, not only shown. iOS has no live regions: it is told. Android reads the region the words appear in.
  useEffect(() => {
    if (failed && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t('common.loadError'));
  }, [failed, t]);

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
        }
      >
        <Column max={wide && ofAge ? TWO_COLUMN_MAX : READABLE_MAX}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="link" style={styles.link} onPress={() => router.navigate('/(student)/schedule')}>
              <Text style={styles.linkText}>{t('studentAbsence.back')}</Text>
            </TouchableOpacity>
            <Text accessibilityRole="header" style={styles.title}>
              {t('studentAbsence.title')}
            </Text>
            <Text style={styles.muted}>{ofAge ? t('studentAbsence.subtitle') : t('studentAbsence.notOfAge')}</Text>
          </View>
          {ofAge ? (
            <>
              {/* In the tree before a failure is: a region that appears with its words is not read out. */}
              <View accessibilityLiveRegion="polite" collapsable={false}>
                {failed ? <Text style={styles.errorText}>{t('common.loadError')}</Text> : null}
              </View>
              {isLoading ? (
                <ActivityIndicator size="large" color={colors.primary} style={styles.spinner} />
              ) : (
                <View style={wide ? styles.split : null}>
                  <View style={wide ? styles.half : null}>
                    <AbsenceReportForm
                      own
                      studentId={pupilId}
                      today={todayFor()}
                      applyLeave={toLeave}
                      onPastDay={readToday}
                      onReported={load}
                    />
                    <SchoolContactCard />
                  </View>
                  <View style={wide ? styles.half : null}>
                    {reports ? (
                      <>
                        <View style={[styles.header, wide && styles.headerBeside]}>
                          <Text accessibilityRole="header" style={styles.sectionTitle}>
                            {t('guardian.reportsTitle')}
                          </Text>
                        </View>
                        <AbsenceReportList reports={reports} me={pupilId} todayFor={todayFor} onRemoved={load} />
                      </>
                    ) : null}
                  </View>
                </View>
              )}
            </>
          ) : null}
          {/* Where there is no form to stand beside: while it loads, and where the school does not have the pupil as of age. */}
          {!ofAge || isLoading ? <SchoolContactCard /> : null}
          <View style={styles.footerSpace} />
        </Column>
      </ScrollView>
    </SafeAreaView>
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  headerBeside: { paddingTop: 0 },
  link: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: { color: c.text, fontWeight: '600', textDecorationLine: 'underline' },
  title: { color: c.text, fontSize: 22, fontWeight: '700' },
  muted: { color: c.textMuted, fontSize: 13, marginTop: 2 },
  sectionTitle: { color: c.text, fontSize: 16, fontWeight: '700' },
  errorText: { color: c.danger, paddingHorizontal: 16, paddingBottom: 8 },
  spinner: { marginTop: 24 },
  footerSpace: { height: 32 },
  split: { flexDirection: 'row', alignItems: 'flex-start' },
  half: { flexBasis: 0, flexGrow: 1 },
}));
