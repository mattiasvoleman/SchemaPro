import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Text, TouchableOpacity, View } from 'react-native';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { useI18n } from '../../context/LocaleContext';
import { DateButton } from '../../components/DateButton';
import { TimeButton } from '../../components/TimeButton';
import { reportAbsence, reportErrorKey } from '../../services/absenceReports';
import type { AbsenceReportType } from '../../types';

const TYPES: readonly AbsenceReportType[] = ['SICK', 'APPOINTMENT', 'OTHER'];

export interface AbsenceReportFormProps {
  /** Whom the report is about; null while nobody is chosen. */
  readonly studentId: string | null;
  /** Today where that pupil's school is. */
  readonly today: string;
  /** What the card starts with: the guardian's choice of child. */
  readonly header?: React.ReactNode;
  /** A pupil of age reports themself: what is said of a longer absence names no child. */
  readonly own?: boolean;
  /** The way to the leave request, where the app has one for the reader. */
  readonly applyLeave?: () => void;
  /** Said in place of the fields, where nothing may be reported about whoever is chosen. */
  readonly closed?: string;
  /** The gateway said the child has come of age: the children are read again. A pupil's own form never hears it. */
  onCameOfAge?(): Promise<unknown>;
  /** The gateway said the day has passed: true once the school's today has been read again. */
  onPastDay(): Promise<boolean>;
  /** A report went through. */
  onReported(): Promise<unknown>;
}

/**
 * The frånvaroanmälan: a guardian's about the child chosen, and a pupil of age's about themself. A whole day, a part of
 * one day, or several school days, from the school's today on. It asks for no note.
 */
export function AbsenceReportForm({ studentId, today, header, own = false, applyLeave, closed, onCameOfAge, onPastDay, onReported }: AbsenceReportFormProps): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useAbsenceFormStyles();
  const { t } = useI18n();
  // Null until a day is picked: the pupil's today.
  const [date, setDate] = useState<string | null>(null);
  // The last day of a report of several; null, or a day before the first, is the first day alone.
  const [until, setUntil] = useState<string | null>(null);
  const [partOfDay, setPartOfDay] = useState(false);
  const [fromTime, setFromTime] = useState('08:00');
  const [toTime, setToTime] = useState('12:00');
  const [type, setType] = useState<AbsenceReportType>('SICK');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const reportDate = date ?? today;
  const reportUntil = until !== null && until > reportDate ? until : reportDate;
  const several = reportUntil > reportDate;
  // A last day the first is moved past is forgotten, so it does not come back when the first is moved back.
  const pickFirstDay = useCallback((value: string): void => {
    setDate(value);
    setUntil((last) => (last !== null && value > last ? null : last));
  }, []);

  const submit = useCallback(async () => {
    if (!studentId) {
      Alert.alert(t('guardian.alertTitle'), t('guardian.pickChild'));
      return;
    }
    if (!several && partOfDay && toTime <= fromTime) {
      Alert.alert(t('guardian.alertTitle'), t('guardian.timesBackwards'));
      return;
    }
    setIsSubmitting(true);
    try {
      // The gateway takes the school from the pupil and the reporter from the
      // session, and refuses a child who is not this guardian's.
      const written = await reportAbsence({
        studentId,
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
      await onReported();
    } catch (submitError) {
      // The gateway's own refusal stays in the log; the reader gets a sentence.
      console.warn(`[Absence] Report failed: ${submitError instanceof Error ? submitError.name : 'unknown'}`);
      let key = reportErrorKey(submitError);
      // The day turned while the screen stood: the school's today is read again and the form goes there, so that
      // whoever meant today sends again.
      if (key === 'guardian.passedDay' && (await onPastDay())) {
        setDate(null);
        key = 'guardian.passedDayReset';
      }
      // The child came of age while the screen stood: read again, so that the form gives way to the line that says so.
      if (key === 'guardian.childCameOfAge') await onCameOfAge?.();
      const tooLong = key === 'guardian.tooLong';
      // Too long a span is a leave request: the way there is beside the sentence.
      Alert.alert(
        t('guardian.alertTitle'),
        t(tooLong && own ? 'studentAbsence.tooLong' : key),
        tooLong && applyLeave ? [{ text: t('picker.close'), style: 'cancel' }, { text: t('guardian.applyLeave'), onPress: applyLeave }] : undefined,
      );
    } finally {
      setIsSubmitting(false);
    }
  }, [studentId, reportDate, reportUntil, several, partOfDay, fromTime, toTime, type, own, applyLeave, onCameOfAge, onPastDay, onReported, t]);

  // After the hooks: what was picked is still picked when a child who can be reported for is chosen again.
  if (closed) {
    return (
      <View style={styles.card}>
        {header}
        <Text style={styles.hint}>{closed}</Text>
      </View>
    );
  }

  return (
    <View style={styles.card}>
      {header}

      <DateButton label={t('guardian.from')} value={reportDate} min={today} onChange={pickFirstDay} />
      <DateButton label={t('guardian.until')} value={reportUntil} min={reportDate} onChange={setUntil} />
      <Text style={styles.hint}>{t(own ? 'studentAbsence.spanHint' : 'guardian.spanHint')}</Text>
      {applyLeave ? (
        <TouchableOpacity accessibilityRole="link" style={styles.link} onPress={applyLeave}>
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
    </View>
  );
}

/** The card's styles, for what a screen puts at the top of it too. */
export const useAbsenceFormStyles = makeStyles((c) => ({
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
}));
