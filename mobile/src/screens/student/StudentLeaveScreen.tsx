import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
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
import { fetchFamilySchedule } from '../../services/familySchedule';
import { DEFAULT_LEAVE_POLICY, fetchLeaveRequests } from '../../services/leaveRequests';
import { LeaveRequestForm } from '../family/LeaveRequestForm';
import { LeaveRequestList } from '../family/LeaveRequestList';
import { readLeavePolicy } from '../family/readLeavePolicy';
import { Column } from '../../layout/Column';
import { READABLE_MAX, TWO_COLUMN_MAX, sideBySide } from '../../layout/responsive';
import type { LeavePolicy, LeaveRequestRow } from '../../types';

/**
 * A pupil of age applies for their own leave, opened from their schedule and not a tab of its own: the same way as their
 * own absence report (StudentAbsenceScreen.tsx), and the guardian's form and list (screens/family), about the signed-in
 * pupil alone. No child to choose, no name on a row and no guardian asked; every request that waits can be taken back,
 * also one a guardian filed before the pupil came of age, as on the web. The gateway and the database ask whether the
 * pupil is of age; `ofAge` on the profile only decides what is offered here.
 *
 * What was applied for lives in this screen's memory and nowhere else on the phone, and it is read again whenever the
 * screen is looked at. A failed read shows the failure and no list kept from before.
 */
export function StudentLeaveScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { authState } = useAuth();
  const { t } = useI18n();
  const router = useRouter();
  const pupilId = authState.teacherId;
  const ofAge = authState.ofAge === true;
  // Today as the school last said it, with the pupil's week; undefined until it has, and the phone's own day then.
  const [schoolToday, setSchoolToday] = useState<string | undefined>(undefined);
  const [policy, setPolicy] = useState<LeavePolicy>(DEFAULT_LEAVE_POLICY);
  // Null: not read, or the last read failed.
  const [leaves, setLeaves] = useState<LeaveRequestRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const wide = sideBySide(useWindowDimensions().width);
  // Only the latest read is shown: the focus, the foreground and a pull can overlap.
  const asked = useRef(0);

  /** Returns the pupil's requests as read, for the one who has to know what the gateway says now. */
  const load = useCallback(async (): Promise<readonly LeaveRequestRow[] | undefined> => {
    if (!pupilId || !ofAge) return undefined;
    const mine = ++asked.current;
    const [week, rows, read] = await Promise.allSettled([fetchFamilySchedule(pupilId, null), fetchLeaveRequests(), readLeavePolicy()]);
    const own = rows.status === 'fulfilled' ? rows.value.filter((leave) => leave.studentId === pupilId) : null;
    if (mine !== asked.current) return own ?? undefined;
    if (week.status === 'fulfilled') setSchoolToday(week.value.today);
    if (read.status === 'fulfilled' && read.value) setPolicy(read.value);
    setLeaves(own);
    setFailed(rows.status === 'rejected');
    setIsLoading(false);
    return own ?? undefined;
  }, [pupilId, ofAge]);

  useFocusEffect(
    useCallback(() => {
      void load();
      // The day may have turned, or the school may have decided, while the app was away.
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

  const patch = useCallback((id: string, change: (row: LeaveRequestRow) => LeaveRequestRow): void => {
    setLeaves((rows) => rows && rows.map((row) => (row.id === id ? change(row) : row)));
  }, []);

  // A failure is said, not only shown. iOS has no live regions: it is told. Android reads the region the words appear in.
  useEffect(() => {
    if (failed && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t('common.loadError'));
  }, [failed, t]);

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      {/* As on the guardian's Ledighet: the keyboard insets the scroll on iOS, and Android's view gives up its height. */}
      <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'android' ? 'height' : undefined}>
        <ScrollView
          automaticallyAdjustKeyboardInsets
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
          }
        >
          <Column max={wide && ofAge ? TWO_COLUMN_MAX : READABLE_MAX}>
            <View style={styles.header}>
              <TouchableOpacity accessibilityRole="link" style={styles.link} onPress={() => router.navigate('/(student)/schedule')}>
                <Text style={styles.linkText}>{t('studentLeave.back')}</Text>
              </TouchableOpacity>
              <Text accessibilityRole="header" style={styles.title}>
                {t('studentLeave.title')}
              </Text>
              <Text style={styles.muted}>{ofAge ? t('studentLeave.body') : t('studentLeave.notOfAge')}</Text>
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
                      <LeaveRequestForm
                        own
                        studentId={pupilId}
                        me={pupilId}
                        today={schoolDate(schoolToday)}
                        // A pupil of age asks no guardian, so what the school asks of the form leaves that out, as on the web.
                        policy={{ ...policy, requireAllGuardians: false }}
                        reload={load}
                      />
                    </View>
                    <View style={wide ? styles.half : null}>
                      {leaves ? (
                        <>
                          <View style={[styles.header, wide && styles.headerBeside]}>
                            <Text accessibilityRole="header" style={styles.sectionTitle}>
                              {t('studentLeave.listTitle')}
                            </Text>
                            {leaves.length === 0 ? <Text style={styles.muted}>{t('studentLeave.empty')}</Text> : null}
                          </View>
                          <LeaveRequestList own leaves={leaves} me={pupilId} onPatch={patch} reload={load} />
                        </>
                      ) : null}
                    </View>
                  </View>
                )}
              </>
            ) : null}
            {/* Where the school does not have the pupil as of age, how to ask it. */}
            {!ofAge ? <SchoolContactCard /> : null}
            <View style={styles.footerSpace} />
          </Column>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  keyboard: { flex: 1 },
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
