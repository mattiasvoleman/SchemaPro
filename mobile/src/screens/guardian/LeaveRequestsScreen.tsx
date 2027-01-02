import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { fetchChildren } from '../../services/children';
import { DEFAULT_LEAVE_POLICY, fetchLeaveRequests } from '../../services/leaveRequests';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { schoolDate } from '../../i18n/format';
import { LeaveRequestForm } from '../family/LeaveRequestForm';
import { LeaveRequestList } from '../family/LeaveRequestList';
import { readLeavePolicy } from '../family/readLeavePolicy';
import { Column } from '../../layout/Column';
import { READABLE_MAX, TWO_COLUMN_MAX, sideBySide } from '../../layout/responsive';
import type { ChildRow, LeavePolicy, LeaveRequestRow } from '../../types';
import { nameAmong, wholeNameAmong } from '../../utils/childName';

/**
 * Leave requests (ledighetsansökan): submit + follow decisions, and, where the
 * school asks every guardian to consent (Ledighetspolicy), answer. The form and
 * the list are the ones a pupil of age has (screens/family).
 *
 * EVERYTHING THE POLICY ADDS IS OFF UNTIL THE POLICY OR THE ANSWER SAYS SO.
 * The form shows the temporary contact's three fields only when the school's
 * policy has them (and marks them required when it requires them), explains
 * the school's minimum of days ahead when there is one, and says that all
 * guardians are asked when they are. A list row shows consent, a flag or a
 * contact only when the row carries it. A gateway from before the policy
 * sends none of it, and the screen is then the screen it was.
 *
 * WHAT IT NEVER SAYS: who answered what. The applicant sees that the request
 * waits for the guardians' consent, or that it ended because "a guardian" did
 * not consent; a guardian sees their own answer and never the other's.
 *
 * A CONSENT CANNOT BE CHANGED. A yes is sent at once, a no after a question
 * that says so, and neither is ever queued: a phone with no network is told
 * so and the buttons stay. Read again whenever the tab is seen, as a push
 * about a request opens it (appGate leaveConsentTarget).
 *
 * WHOEVER FILED A WAITING REQUEST TAKES IT BACK from its row, after a question
 * that names the child and the days. What became of it is said in an alert,
 * which stays when the row is gone, and the list is read again either way.
 */
export function LeaveRequestsScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { authState } = useAuth();
  const { t } = useI18n();
  const [children, setChildren] = useState<ChildRow[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequestRow[]>([]);
  // The last read of the requests failed: the list must not then look like an empty one.
  const [failed, setFailed] = useState(false);
  const [policy, setPolicy] = useState<LeavePolicy>(DEFAULT_LEAVE_POLICY);
  const [selectedChild, setSelectedChild] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const wide = sideBySide(useWindowDimensions().width);
  /** The newest read: an older answer arriving late never replaces it. */
  const newest = useRef(0);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Returns the requests as read, for the one who has to know what the gateway says now. */
  const load = useCallback(async (): Promise<readonly LeaveRequestRow[] | undefined> => {
    if (!authState.teacherId) return undefined;
    const mine = ++newest.current;
    // A list that fails, or runs out of time, takes neither the children nor the policy with it: the form still works.
    const [kids, rows, read] = await Promise.all([fetchChildren(), fetchLeaveRequests().catch(() => undefined), readLeavePolicy()]).catch((error: unknown) => {
      // No children, no read at all (a phone with no network): said too, and what already stands is kept.
      if (alive.current && mine === newest.current) setFailed(true);
      throw error;
    });
    if (!alive.current || mine !== newest.current) return rows;
    setChildren(kids);
    if (rows) setLeaves(rows);
    setFailed(!rows);
    if (read) setPolicy(read);
    // A child of age applies for their own leave (K6b): the form never stands on one.
    setSelectedChild((current) => (kids.some((kid) => kid.id === current && !kid.ofAge) ? current : (kids.find((kid) => !kid.ofAge)?.id ?? null)));
    return rows;
  }, [authState.teacherId]);

  // A tab stays mounted once opened, and a push about a request opens it: read again whenever it is seen.
  useFocusEffect(
    useCallback(() => {
      void load()
        .catch(() => undefined)
        .finally(() => {
          if (alive.current) setIsLoading(false);
        });
    }, [load]),
  );

  const onRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await load().catch(() => undefined);
    if (alive.current) setIsRefreshing(false);
  }, [load]);

  const childName = useCallback(
    (id: string): string => {
      const child = children.find((entry) => entry.id === id);
      return child ? wholeNameAmong(child, children) : t('common.noValue');
    },
    [children, t],
  );

  const patch = useCallback((id: string, change: (row: LeaveRequestRow) => LeaveRequestRow): void => {
    setLeaves((rows) => rows.map((row) => (row.id === id ? change(row) : row)));
  }, []);

  // A failure is said, not only shown. iOS has no live regions: it is told. Android reads the region the words appear in.
  useEffect(() => {
    if (failed && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t('common.loadError'));
  }, [failed, t]);

  const leaveChildren = useMemo(() => children.filter((child) => !child.ofAge), [children]);
  const ofAgeNames = children.filter((child) => child.ofAge).map((child) => nameAmong(child, children));

  // The child's today is its school's (schoolToday), not the phone's.
  const today = schoolDate(children.find((entry) => entry.id === selectedChild)?.schoolToday);

  if (isLoading) {
    return (
      <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      {/* On iOS the keyboard insets the scroll and keeps the field typed in
          above it, also on an iPad on its side, where the form is shorter
          than the screen and could not otherwise be scrolled. Android ignores
          that prop, and its edge-to-edge window does not shrink for the
          keyboard, so there the view around the scroll gives up the
          keyboard's height, as login does, and the scroll brings the field
          into what is left. A chip or the button takes its tap while the
          keyboard is up. */}
      <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'android' ? 'height' : undefined}>
      <ScrollView
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
        }
      >
        <Column max={wide ? TWO_COLUMN_MAX : READABLE_MAX}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>{t('leave.title')}</Text>
            <Text style={styles.headerSubtitle}>{t('leave.subtitle')}</Text>
          </View>

          <View style={wide ? styles.split : null}>
          <View style={wide ? styles.half : null}>
            <LeaveRequestForm studentId={selectedChild} me={authState.teacherId} today={today} policy={policy} reload={load}>
              {ofAgeNames.length > 0 ? (
                <Text style={styles.headerSubtitle}>{t('leave.childrenOfAge', { names: ofAgeNames.join(', ') })}</Text>
              ) : null}
              <Text style={styles.label}>{t('leave.child')}</Text>
              <View style={styles.chipRow}>
                {leaveChildren.map((child) => (
                  <TouchableOpacity
                    key={child.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: selectedChild === child.id }}
                    onPress={() => setSelectedChild(child.id)}
                    style={[styles.chip, selectedChild === child.id && styles.chipActive]}
                  >
                    <Text
                      style={[styles.chipText, selectedChild === child.id && styles.chipTextActive]}
                    >
                      {nameAmong(child, children)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </LeaveRequestForm>
          </View>

          <View style={wide ? styles.half : null}>
            {/* In the tree before a failure is: a region that appears with its words is not read out. */}
            <View accessibilityLiveRegion="polite" collapsable={false}>
              {failed ? <Text style={styles.errorText}>{t('common.loadError')}</Text> : null}
            </View>
            <LeaveRequestList leaves={leaves} me={authState.teacherId} nameOf={childName} onPatch={patch} reload={load} />
          </View>
          </View>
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
  center: { padding: 32, alignItems: 'center' },
  header: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  headerTitle: { color: c.text, fontSize: 22, fontWeight: '700' },
  headerSubtitle: { color: c.textMuted, fontSize: 13, marginTop: 2 },
  label: { color: c.textMuted, fontSize: 12, marginBottom: 6, marginTop: 10 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  chipActive: { backgroundColor: c.primary, borderColor: c.primary },
  chipText: { color: c.textMuted, fontSize: 13 },
  chipTextActive: { color: c.onPrimary, fontWeight: '600' },
  footerSpace: { height: 32 },
  errorText: { color: c.danger, paddingHorizontal: 16, paddingBottom: 8 },
  split: { flexDirection: 'row', alignItems: 'flex-start' },
  half: { flexBasis: 0, flexGrow: 1 },
}));
