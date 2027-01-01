import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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
import { fetchAbsenceReports, mayWithdraw, removeAbsenceReport, reportAbsence, reportErrorKey } from '../../services/absenceReports';
import { DateButton } from '../../components/DateButton';
import { TimeButton } from '../../components/TimeButton';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { schoolDate } from '../../i18n/format';
import { useWindowDimensions } from 'react-native';
import { Column } from '../../layout/Column';
import { READABLE_MAX, TWO_COLUMN_MAX, sideBySide } from '../../layout/responsive';
import type { AbsenceReportRow, AbsenceReportType, ChildRow } from '../../types';
import { nameAmong, wholeNameAmong } from '../../utils/childName';

const TYPES: readonly AbsenceReportType[] = ['SICK', 'APPOINTMENT', 'OTHER'];

/** Guardian home: children overview + one-tap absence reporting. */
export function GuardianHomeScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { authState } = useAuth();
  const { t } = useI18n();
  const [children, setChildren] = useState<ChildRow[]>([]);
  const [reports, setReports] = useState<AbsenceReportRow[]>([]);
  const [selectedChild, setSelectedChild] = useState<string | null>(null);
  // Null until the guardian picks a day: the selected child's today.
  const [date, setDate] = useState<string | null>(null);
  // The last day of a report of several; null, or a day before the first, is the first day alone.
  const [until, setUntil] = useState<string | null>(null);
  const [partOfDay, setPartOfDay] = useState(false);
  const [fromTime, setFromTime] = useState('08:00');
  const [toTime, setToTime] = useState('12:00');
  const [type, setType] = useState<AbsenceReportType>('SICK');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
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
  const reportDate = date ?? todayFor(selectedChild);
  const reportUntil = until !== null && until > reportDate ? until : reportDate;
  const several = reportUntil > reportDate;
  // A last day the first is moved past is forgotten, so it does not come back when the first is moved back.
  const pickFirstDay = useCallback((value: string): void => {
    setDate(value);
    setUntil((last) => (last !== null && value > last ? null : last));
  }, []);
  const router = useRouter();
  // A child of age applies for their own leave: no way there from their report.
  const mayApplyForLeave = children.some((child) => child.id === selectedChild && !child.ofAge);
  // Also a child of age: the screen says why it shows nothing. Not a pupil who has left, about whom the gateway answers nothing.
  const attendanceOf = children.find((child) => child.id === selectedChild && child.isActive);
  const toLeave = useCallback(() => router.push('/(guardian)/leave'), [router]);
  // A child of age reports their own absence: chosen here, there is a line and no form.
  const ofAge = children.find((child) => child.id === selectedChild && child.ofAge);

  const submit = useCallback(async () => {
    if (!selectedChild) {
      Alert.alert(t('guardian.alertTitle'), t('guardian.pickChild'));
      return;
    }
    if (!several && partOfDay && toTime <= fromTime) {
      Alert.alert(t('guardian.alertTitle'), t('guardian.timesBackwards'));
      return;
    }
    setIsSubmitting(true);
    try {
      // The gateway takes the school from the child and the reporter from the
      // session, and refuses a child who is not this guardian's.
      const written = await reportAbsence({
        studentId: selectedChild,
        date: reportDate,
        type,
        // Several days are whole days: the times are one date's.
        ...(several ? { endDate: reportUntil } : partOfDay ? { startTime: fromTime, endTime: toTime } : {}),
      });
      const sentences = [written?.dates ? t('guardian.reportedDays', { count: written.dates.length }) : t('guardian.reported')];
      const already = written?.alreadyReported?.length ?? 0;
      if (already > 0) sentences.push(t('guardian.alreadyReported', { count: already }));
      Alert.alert(t('guardian.alertTitle'), sentences.join(' '));
      setUntil(null);
      await load();
    } catch (submitError) {
      // The gateway's own refusal stays in the log; the reader gets a sentence.
      console.warn(`[Guardian] Absence report failed: ${submitError instanceof Error ? submitError.name : 'unknown'}`);
      let key = reportErrorKey(submitError);
      // The day turned while the screen stood: the children are read again for their school's today and the form goes there,
      // so that whoever meant today sends again.
      if (key === 'guardian.passedDay' && (await load())) {
        setDate(null);
        key = 'guardian.passedDayReset';
      }
      // The child came of age while the screen stood: read again, so that the form gives way to the line that says so.
      if (key === 'guardian.childCameOfAge') await load();
      // Too long a span is a leave request: the way there is beside the sentence.
      Alert.alert(
        t('guardian.alertTitle'),
        t(key),
        key === 'guardian.tooLong' && mayApplyForLeave ? [{ text: t('picker.close'), style: 'cancel' }, { text: t('guardian.applyLeave'), onPress: toLeave }] : undefined,
      );
    } finally {
      setIsSubmitting(false);
    }
  }, [selectedChild, reportDate, reportUntil, several, partOfDay, fromTime, toTime, type, mayApplyForLeave, toLeave, load, t]);

  const removeReport = useCallback(
    async (id: string) => {
      try {
        await removeAbsenceReport(id);
      } catch {
        Alert.alert(t('guardian.alertTitle'), t('guardian.reportFailed'));
        return;
      }
      await load();
    },
    [load, t],
  );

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
            <View style={styles.card}>
              <Text style={styles.label}>{t('guardian.child')}</Text>
              <View style={styles.chipRow}>
                {children.map((child) => (
                  <TouchableOpacity
                    key={child.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: selectedChild === child.id }}
                    onPress={() => setSelectedChild(child.id)}
                    style={[styles.chip, selectedChild === child.id && styles.chipActive]}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        selectedChild === child.id && styles.chipTextActive,
                      ]}
                    >
                      {nameAmong(child, children)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              {attendanceOf ? (
                <TouchableOpacity
                  accessibilityRole="link"
                  style={styles.link}
                  onPress={() => router.push({ pathname: '/(guardian)/attendance', params: { studentId: attendanceOf.id } })}
                >
                  <Text style={styles.linkText}>{t('childAttendance.forChild', { name: nameAmong(attendanceOf, children) })}</Text>
                </TouchableOpacity>
              ) : null}

              {ofAge ? (
                <Text style={styles.hint}>{t('guardian.childOfAge', { name: nameAmong(ofAge, children) })}</Text>
              ) : (
                <>
                  <DateButton label={t('guardian.from')} value={reportDate} min={todayFor(selectedChild)} onChange={pickFirstDay} />
                  <DateButton label={t('guardian.until')} value={reportUntil} min={reportDate} onChange={setUntil} />
                  <Text style={styles.hint}>{t('guardian.spanHint')}</Text>
                  {mayApplyForLeave ? (
                    <TouchableOpacity accessibilityRole="link" style={styles.link} onPress={toLeave}>
                      <Text style={styles.linkText}>{t('guardian.applyLeave')}</Text>
                    </TouchableOpacity>
                  ) : null}

                  {several ? (
                    <Text style={styles.hint}>{t('guardian.severalDays')}</Text>
                  ) : (
                    <View style={[styles.chipRow, styles.dayPart]}>
                      {[false, true].map((part) => (
                        <TouchableOpacity
                          key={String(part)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: partOfDay === part }}
                          onPress={() => setPartOfDay(part)}
                          style={[styles.chip, styles.dayChip, partOfDay === part && styles.chipActive]}
                        >
                          <Text style={[styles.chipText, partOfDay === part && styles.chipTextActive]}>
                            {part ? t('guardian.partOfDay') : t('guardian.wholeDay')}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                  {!several && partOfDay ? (
                    <View style={styles.times}>
                      <View style={styles.time}>
                        <TimeButton label={t('guardian.fromTime')} value={fromTime} onChange={setFromTime} />
                      </View>
                      <View style={styles.time}>
                        <TimeButton label={t('guardian.toTime')} value={toTime} onChange={setToTime} />
                      </View>
                    </View>
                  ) : null}

                  <Text style={styles.label}>{t('guardian.reasonLabel')}</Text>
                  <View style={styles.chipRow}>
                    {TYPES.map((value) => (
                      <TouchableOpacity
                        key={value}
                        accessibilityRole="button"
                        accessibilityState={{ selected: type === value }}
                        onPress={() => setType(value)}
                        style={[styles.chip, type === value && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, type === value && styles.chipTextActive]}>
                          {t(`guardian.types.${value}`)}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  <TouchableOpacity
                    accessibilityRole="button"
                    style={[styles.submit, isSubmitting && styles.submitDisabled]}
                    onPress={() => void submit()}
                    disabled={isSubmitting}
                  >
                    {isSubmitting ? (
                      <ActivityIndicator color={colors.onPrimary} />
                    ) : (
                      <Text style={styles.submitText}>{t('guardian.submit')}</Text>
                    )}
                  </TouchableOpacity>
                </>
              )}
            </View>
          )}
          </View>

          <View style={wide ? styles.half : null}>
          <View style={[styles.header, wide && styles.headerBeside]}>
            <Text style={styles.sectionTitle}>{t('guardian.reportsTitle')}</Text>
          </View>
          {reports.length === 0 ? (
            <Text style={styles.emptyBody}>{t('guardian.reportsEmpty')}</Text>
          ) : (
            reports.map((report) => (
              <View key={report.id} style={styles.reportRow}>
                <View style={styles.reportInfo}>
                  <Text style={styles.reportName}>{childName(report.studentId)}</Text>
                  <Text style={styles.reportMeta}>
                    {[
                      report.date.slice(0, 10),
                      t(`guardian.types.${report.type}`),
                      report.startTime
                        ? `${report.startTime.slice(0, 5)}–${report.endTime?.slice(0, 5) ?? ''}`
                        : t('common.fullDay'),
                    ].join(' · ')}
                  </Text>
                </View>
                {/* Only the reporter takes a report back, and only before its day
                    has passed in the school's day: the gateway says which
                    (removable) and refuses the rest, so nobody is offered a
                    button that can only fail, wherever the phone is. */}
                {mayWithdraw(report, authState.teacherId, todayFor(report.studentId)) ? (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={t('guardian.deleteA11y')}
                    onPress={() => void removeReport(report.id)}
                  >
                    <Text style={styles.deleteText}>{t('common.delete')}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ))
          )}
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
  card: {
    backgroundColor: c.surface,
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
  },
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
  hint: { color: c.textMuted, fontSize: 12, marginTop: 8 },
  link: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: { color: c.text, fontWeight: '600', textDecorationLine: 'underline' },
  dayPart: { marginTop: 10 },
  dayChip: { minHeight: 44, justifyContent: 'center' },
  times: { flexDirection: 'row', gap: 8 },
  time: { flex: 1 },
  submit: {
    backgroundColor: c.primary,
    borderRadius: 10,
    alignItems: 'center',
    paddingVertical: 12,
    marginTop: 16,
  },
  submitDisabled: { opacity: 0.6 },
  submitText: { color: c.onPrimary, fontWeight: '700' },
  reportRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: c.surface,
    borderColor: c.borderSubtle,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginBottom: 8,
  },
  reportInfo: { flexShrink: 1 },
  reportName: { color: c.text, fontWeight: '600' },
  reportMeta: { color: c.textMuted, fontSize: 12, marginTop: 2 },
  deleteText: { color: c.danger, fontWeight: '600' },
  emptyTitle: { color: c.text, fontSize: 16, fontWeight: '700' },
  emptyBody: { color: c.textMuted, paddingHorizontal: 16, paddingBottom: 8 },
  footerSpace: { height: 32 },
  split: { flexDirection: 'row', alignItems: 'flex-start' },
  half: { flexBasis: 0, flexGrow: 1 },
  headerBeside: { paddingTop: 0 },
}));
