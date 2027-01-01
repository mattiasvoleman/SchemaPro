import React, { useCallback, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, Platform, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import {
  asksForContact,
  filingErrorText,
  isUnanswered,
  listedAsSent,
  mayStillArrive,
  requestLeave,
  type LeaveRequestFiled,
} from '../../services/leaveRequests';
import { withinTime } from '../../services/answerLimit';
import { useI18n } from '../../context/LocaleContext';
import { shiftDate } from '../../i18n/format';
import { DateButton } from '../../components/DateButton';
import type { LeaveContactMode, LeavePolicy, LeaveRequestRow } from '../../types';
import { LeaveNote } from './LeaveNote';

/** The most days one request covers, as the gateway counts them (LEAVE_REQUEST_MAX_DAYS), the first included. */
const MAX_DAYS = 366;

/**
 * The application for leave: the days, the reason and, where the school's policy has them, the temporary contact. The
 * guardian's form, with the choice of child above the days (`children`), and a pupil of age's own (`own`), about the
 * signed-in pupil alone.
 *
 * It draws text fields, so the screen that draws it keeps it above the keyboard (screenLayout.test).
 *
 * A filing that gets no answer may have reached the school, so the list is read before anything is said: the form is
 * emptied where the request is in it, and otherwise keeps what was written.
 */
export function LeaveRequestForm({
  own = false,
  studentId,
  me,
  today,
  policy,
  reload,
  children,
}: {
  readonly own?: boolean;
  /** Whom the request is about; null while there is nobody to choose. */
  readonly studentId: string | null;
  /** The signed-in person: whose request in the list can be the one that was sent. */
  readonly me: string | null;
  /** Today by that pupil's school (yyyy-mm-dd). */
  readonly today: string;
  readonly policy: LeavePolicy;
  /** Reads the list again, and answers what it says now; the button stays busy until it has, or the time is up. */
  reload(): Promise<readonly LeaveRequestRow[] | undefined>;
  readonly children?: React.ReactNode;
}): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t } = useI18n();
  // Null until a day is picked: the school's today.
  const [startInput, setStartDate] = useState<string | null>(null);
  const [endInput, setEndDate] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactRelation, setContactRelation] = useState('');
  // The gateway asked for a contact that the policy read did not promise (an older read, or one that failed): show the fields.
  const [contactAsked, setContactAsked] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const startDate = startInput ?? today;
  // The last day follows the first where it would fall before it.
  const endDate = endInput !== null && endInput > startDate ? endInput : startDate;
  /** The latest last day offered: a year with the first on a pupil's own form, as on the web. */
  const lastDay = (first: string): string | undefined => (own ? shiftDate(first, MAX_DAYS - 1) : undefined);
  // A last day that the first is moved past, or away from by more than a request covers, is forgotten, so it does not
  // come back when the first is moved back.
  const pickFirstDay = (value: string): void => {
    setStartDate(value);
    const latest = lastDay(value);
    setEndDate((last) => (last !== null && (value > last || (latest !== undefined && last > latest)) ? null : last));
  };

  const contactMode: LeaveContactMode = policy.contact !== 'OFF' ? policy.contact : contactAsked ? 'REQUIRED' : 'OFF';

  /** iOS has no live regions: it is told. Android reads the region the sentence appears in, and is not told twice. */
  const announce = useCallback((text: string): void => {
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
  }, []);

  const submit = useCallback(async () => {
    if (!studentId || reason.trim().length < 3) {
      Alert.alert(t('leave.alertTitle'), t(own ? 'studentLeave.writeReason' : 'leave.pickChildAndReason'));
      return;
    }
    setSubmitError(null);
    setIsSubmitting(true);
    const refuse = (text: string): void => {
      setSubmitError(text);
      announce(text);
    };
    const empty = (): void => {
      setReason('');
      setContactName('');
      setContactPhone('');
      setContactRelation('');
      setContactAsked(false);
    };
    /** The list as it is now, or undefined where it could not be read in time. */
    const readAgain = (): Promise<readonly LeaveRequestRow[] | undefined> => withinTime(() => reload()).catch(() => undefined);
    try {
      // No status: a new request is undecided, and the school decides it. The
      // gateway takes the school from the pupil and the requester from the
      // session, and the pupil's mentor is told when the school's delegation
      // gives it to them to decide. The contact goes only when the form
      // showed its fields; the gateway judges whether it is enough.
      const sent = { studentId, startDate, endDate, reason, ...(contactMode !== 'OFF' ? { contactName, contactPhone, contactRelation } : {}) };
      let filed: LeaveRequestFiled;
      try {
        filed = await requestLeave(sent);
      } catch (submitFailure) {
        console.warn(`[Leave] Request failed: ${submitFailure instanceof Error ? submitFailure.name : 'unknown'}`);
        if (asksForContact(submitFailure)) setContactAsked(true);
        if (!isUnanswered(submitFailure)) {
          refuse(filingErrorText(submitFailure, t, policy.minDaysAhead));
          return;
        }
        // The answer is what was lost, perhaps, and not the request: a second tap would then file it twice.
        const rows = await readAgain();
        if (rows === undefined) refuse(t('leave.filing.noAnswer'));
        else if (!listedAsSent(rows, sent, me)) refuse(t(mayStillArrive(submitFailure) ? 'leave.filing.noAnswer' : 'leave.filing.notListed'));
        else {
          empty();
          Alert.alert(t('leave.alertTitle'), t('leave.filing.arrived'));
        }
        return;
      }
      empty();
      // What the answer says about this request, after the usual sentence: that every guardian is asked, that it was flagged.
      const sentences = [t('leave.submitted')];
      if (filed?.consentRequired) sentences.push(t('leave.submittedConsent'));
      if (filed?.shortNotice) sentences.push(t('leave.submittedFlagged'));
      Alert.alert(t('leave.alertTitle'), sentences.join(' '));
      await readAgain();
    } finally {
      setIsSubmitting(false);
    }
  }, [own, studentId, startDate, endDate, reason, contactMode, contactName, contactPhone, contactRelation, policy.minDaysAhead, me, reload, announce, t]);

  const fieldLabel = (key: 'leave.contactName' | 'leave.contactPhone' | 'leave.contactRelation' | 'studentLeave.contactRelation'): string =>
    t(contactMode === 'REQUIRED' ? 'leave.fieldRequired' : 'leave.fieldOptional', { label: t(key) });
  const nameLabel = fieldLabel('leave.contactName');
  const phoneLabel = fieldLabel('leave.contactPhone');
  const relationLabel = fieldLabel(own ? 'studentLeave.contactRelation' : 'leave.contactRelation');
  const contactHint =
    contactMode === 'REQUIRED'
      ? own
        ? 'studentLeave.contactHintRequired'
        : 'leave.contactHintRequired'
      : own
        ? 'studentLeave.contactHintOptional'
        : 'leave.contactHintOptional';

  return (
    <View style={styles.card}>
      {children}
      <DateButton label={t('leave.from')} value={startDate} min={today} onChange={pickFirstDay} />
      <DateButton label={t('leave.to')} value={endDate} min={startDate} max={lastDay(startDate)} onChange={setEndDate} />
      {/* The school's minimum, in words, where the days are chosen. */}
      {policy.minDaysAhead !== null ? (
        <Text style={styles.hint}>
          {t(policy.shortNotice === 'FLAG' ? 'leave.minDaysFlag' : 'leave.minDaysRefuse', { count: policy.minDaysAhead })}
        </Text>
      ) : null}
      <Text style={styles.label}>{t('leave.reason')}</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        accessibilityLabel={t('leave.reason')}
        value={reason}
        onChangeText={setReason}
        multiline
        placeholder={t('leave.reasonPlaceholder')}
        placeholderTextColor={colors.textMuted}
      />
      {contactMode !== 'OFF' ? (
        <View>
          <Text style={styles.sectionTitle} accessibilityRole="header">
            {t('leave.contactTitle')}
          </Text>
          <Text style={styles.hint}>{t(contactHint)}</Text>
          <Text style={styles.label}>{nameLabel}</Text>
          <TextInput
            style={styles.input}
            accessibilityLabel={nameLabel}
            value={contactName}
            onChangeText={setContactName}
            maxLength={100}
            autoCapitalize="words"
            // A third party's details: never the phone's own autofill of the person's.
            autoComplete="off"
            importantForAutofill="no"
            textContentType="none"
            placeholderTextColor={colors.textMuted}
          />
          <Text style={styles.label}>{phoneLabel}</Text>
          <TextInput
            style={styles.input}
            accessibilityLabel={phoneLabel}
            value={contactPhone}
            onChangeText={setContactPhone}
            maxLength={30}
            keyboardType="phone-pad"
            autoComplete="off"
            importantForAutofill="no"
            textContentType="none"
            placeholderTextColor={colors.textMuted}
          />
          <Text style={styles.label}>{relationLabel}</Text>
          <TextInput
            style={styles.input}
            accessibilityLabel={relationLabel}
            value={contactRelation}
            onChangeText={setContactRelation}
            maxLength={60}
            autoComplete="off"
            importantForAutofill="no"
            textContentType="none"
            placeholderTextColor={colors.textMuted}
          />
        </View>
      ) : null}
      {policy.requireAllGuardians ? <Text style={styles.hint}>{t('leave.allGuardiansHint')}</Text> : null}
      {/* Always mounted, so a screen reader that follows live regions says what the form refused. */}
      <View accessibilityLiveRegion="polite" collapsable={false}>
        {submitError !== null ? <LeaveNote tone="danger" text={submitError} /> : null}
      </View>
      <TouchableOpacity
        accessibilityRole="button"
        style={[styles.submit, isSubmitting && styles.submitDisabled]}
        onPress={() => void submit()}
        disabled={isSubmitting}
      >
        {isSubmitting ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.submitText}>{t('leave.submit')}</Text>}
      </TouchableOpacity>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  card: {
    backgroundColor: c.surface,
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginBottom: 16,
  },
  label: { color: c.textMuted, fontSize: 12, marginBottom: 6, marginTop: 10 },
  hint: { color: c.textMuted, fontSize: 12, lineHeight: 17, marginTop: 8 },
  sectionTitle: { color: c.text, fontSize: 14, fontWeight: '700', marginTop: 18 },
  input: {
    backgroundColor: c.background,
    borderColor: c.borderStrong,
    borderWidth: 1,
    borderRadius: 10,
    color: c.text,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  multiline: { minHeight: 70, textAlignVertical: 'top' },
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
