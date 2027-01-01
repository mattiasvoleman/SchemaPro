import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { fetchChildren } from '../../services/children';
import { fetchAbsenceReports } from '../../services/absenceReports';
import { AbsenceReportForm, useAbsenceFormStyles } from '../family/AbsenceReportForm';
import { AbsenceReportList } from '../family/AbsenceReportList';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { SchoolContactCard } from '../../components/SchoolContactCard';
import { schoolDate } from '../../i18n/format';
import { useWindowDimensions } from 'react-native';
import { Column } from '../../layout/Column';
import { READABLE_MAX, TWO_COLUMN_MAX, sideBySide } from '../../layout/responsive';
import type { AbsenceReportRow, ChildRow } from '../../types';
import { nameAmong, wholeNameAmong } from '../../utils/childName';

/** Guardian home: children overview + one-tap absence reporting. */
export function GuardianHomeScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const form = useAbsenceFormStyles();
  const { authState } = useAuth();
  const { t } = useI18n();
  const [children, setChildren] = useState<ChildRow[]>([]);
  const [reports, setReports] = useState<AbsenceReportRow[]>([]);
  const [selectedChild, setSelectedChild] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wide = sideBySide(useWindowDimensions().width);

  /** True when the children and the reports were read. */
  const load = useCallback(async (): Promise<boolean> => {
    if (!authState.teacherId) return false;
    try {
      const [kids, existing] = await Promise.all([
        fetchChildren(),
        fetchAbsenceReports(),
      ]);
      setChildren(kids);
      setReports(existing);
      // The first child the guardian may report for, where there is one.
      setSelectedChild((current) => current ?? (kids.find((kid) => !kid.ofAge) ?? kids[0])?.id ?? null);
      setError(null);
      return true;
    } catch {
      setError(t('common.loadError'));
      return false;
    }
  }, [authState.teacherId, t]);

  useEffect(() => {
    void load().finally(() => setIsLoading(false));
  }, [load]);

  const onRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await load();
    setIsRefreshing(false);
  }, [load]);

  const childName = useCallback(
    (id: string): string => {
      const child = children.find((entry) => entry.id === id);
      return child ? wholeNameAmong(child, children) : t('common.noValue');
    },
    [children, t],
  );

  // A child's today is its school's (schoolToday), not the phone's: the
  // gateway holds the report to the school's day, wherever the phone is.
  const todayFor = useCallback(
    (id: string | null): string => schoolDate(children.find((entry) => entry.id === id)?.schoolToday),
    [children],
  );
  const router = useRouter();
  // A child of age applies for their own leave: no way there from their report.
  const mayApplyForLeave = children.some((child) => child.id === selectedChild && !child.ofAge);
  // Also a child of age: the screen says why it shows nothing. Not a pupil who has left, about whom the gateway answers nothing.
  const attendanceOf = children.find((child) => child.id === selectedChild && child.isActive);
  const toLeave = useCallback(() => router.push('/(guardian)/leave'), [router]);
  // A child of age reports their own absence: chosen here, there is a line and no form.
  const ofAge = children.find((child) => child.id === selectedChild && child.ofAge);

  if (isLoading) {
    return (
      <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
        <Column max={READABLE_MAX}>
          <View style={styles.center}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
          {/* Also while the screen loads: offline, the sign-in's refresh can hold it for half a minute. */}
          <SchoolContactCard />
        </Column>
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
            <Text style={styles.headerTitle}>{t('guardian.title')}</Text>
            <Text style={styles.headerSubtitle}>{t('guardian.subtitle')}</Text>
          </View>
          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          <View style={wide ? styles.split : null}>
          <View style={wide ? styles.half : null}>
          {children.length === 0 ? (
            <View style={styles.center}>
              <Text style={styles.emptyTitle}>{t('guardian.noChildrenTitle')}</Text>
              <Text style={styles.emptyBody}>{t('guardian.noChildrenBody')}</Text>
            </View>
          ) : (
            <AbsenceReportForm
              studentId={selectedChild}
              today={todayFor(selectedChild)}
              applyLeave={mayApplyForLeave ? toLeave : undefined}
              closed={ofAge ? t('guardian.childOfAge', { name: nameAmong(ofAge, children) }) : undefined}
              onCameOfAge={load}
              onPastDay={load}
              onReported={load}
              header={
                <>
                  <Text style={form.label}>{t('guardian.child')}</Text>
                  <View style={form.chipRow}>
                    {children.map((child) => (
                      <TouchableOpacity
                        key={child.id}
                        accessibilityRole="button"
                        accessibilityState={{ selected: selectedChild === child.id }}
                        onPress={() => setSelectedChild(child.id)}
                        style={[form.chip, selectedChild === child.id && form.chipActive]}
                      >
                        <Text style={[form.chipText, selectedChild === child.id && form.chipTextActive]}>
                          {nameAmong(child, children)}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  {attendanceOf ? (
                    <TouchableOpacity
                      accessibilityRole="link"
                      style={form.link}
                      onPress={() => router.push({ pathname: '/(guardian)/attendance', params: { studentId: attendanceOf.id } })}
                    >
                      <Text style={form.linkText}>{t('childAttendance.forChild', { name: nameAmong(attendanceOf, children) })}</Text>
                    </TouchableOpacity>
                  ) : null}
                </>
              }
            />
          )}
          <SchoolContactCard />
          </View>

          <View style={wide ? styles.half : null}>
          <View style={[styles.header, wide && styles.headerBeside]}>
            <Text style={styles.sectionTitle}>{t('guardian.reportsTitle')}</Text>
          </View>
          <AbsenceReportList reports={reports} me={authState.teacherId} todayFor={todayFor} nameOf={childName} onRemoved={load} />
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
  sectionTitle: { color: c.text, fontSize: 16, fontWeight: '700' },
  errorText: { color: c.danger, paddingHorizontal: 16, paddingBottom: 8 },
  emptyTitle: { color: c.text, fontSize: 16, fontWeight: '700' },
  emptyBody: { color: c.textMuted, paddingHorizontal: 16, paddingBottom: 8 },
  footerSpace: { height: 32 },
  split: { flexDirection: 'row', alignItems: 'flex-start' },
  half: { flexBasis: 0, flexGrow: 1 },
  headerBeside: { paddingTop: 0 },
}));
