import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, Platform, Text, TouchableOpacity, View } from 'react-native';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { DISABLED_OPACITY, type Tone } from '../../theme/tokens';
import { ApiError } from '../../services/api';
import {
  answerLeaveConsent,
  consentErrorText,
  unansweredConsent,
  deciderOf,
  isUnanswered,
  omitKey,
  unansweredWithdrawText,
  withConsentAnswer,
  withdrawErrorText,
  withdrawLeaveRequest,
} from '../../services/leaveRequests';
import { withinTime } from '../../services/answerLimit';
import { useI18n } from '../../context/LocaleContext';
import type { LeaveRequestRow, LeaveRequestStatus } from '../../types';
import { LeaveNote } from './LeaveNote';

/** One meaning per colour, as the web's LEAVE_STATUS_VARIANT: an undecided request needs action. */
const STATUS_TONE: Record<LeaveRequestStatus, Tone> = {
  PENDING: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
  // Ended by a guardian's "no", not decided by the school: neither a yes nor the school's no.
  GUARDIAN_DECLINED: 'neutral',
  WITHDRAWN: 'neutral',
};

/**
 * The leave requests in a list, with what can be done from a row: a guardian's
 * answer to the school's question of consent, and the withdrawal of a request
 * that still waits. The guardian's list and a pupil of age's own (`own`), whose
 * rows are headed by the days, name nobody, ask nothing and offer the
 * withdrawal on every request that waits: each is about the pupil.
 *
 * A CONSENT CANNOT BE CHANGED. A yes is sent at once, a no after a question
 * that says so, and neither is ever queued: a phone with no network is told
 * so and the buttons stay.
 *
 * A withdrawal is asked about first. What became of it is said in an alert,
 * which stays when the row is gone, and the list is read again either way.
 */
export function LeaveRequestList({
  leaves,
  me,
  own = false,
  nameOf,
  onPatch,
  reload,
}: {
  readonly leaves: readonly LeaveRequestRow[];
  /** The signed-in person: a guardian takes back what they filed. */
  readonly me: string | null;
  readonly own?: boolean;
  /** The child's name on a guardian's row and in its questions. */
  readonly nameOf?: (studentId: string) => string;
  /** What a tap did, drawn over the list at once; the read after it is the gateway's own word. */
  readonly onPatch: (id: string, patch: (row: LeaveRequestRow) => LeaveRequestRow) => void;
  /** Reads the list again, and answers what it says now. */
  reload(): Promise<readonly LeaveRequestRow[] | undefined>;
}): React.JSX.Element {
  const { t } = useI18n();
  // Per request: the answer that is in the air (true: consent), and what became of a tap that was not recorded.
  const [answering, setAnswering] = useState<Readonly<Record<string, boolean>>>({});
  const [answerNotes, setAnswerNotes] = useState<Readonly<Record<string, string>>>({});
  // Per request: a withdrawal in the air.
  const [withdrawing, setWithdrawing] = useState<Readonly<Record<string, true>>>({});
  const alive = useRef(true);
  /** One write per request in the air, an answer or a withdrawal: a second tap before the render is dropped. */
  const inFlight = useRef(new Set<string>());

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const childName = useCallback((id: string): string => nameOf?.(id) ?? '', [nameOf]);

  /** iOS has no live regions: it is told. Android reads the region the sentence appears in, and is not told twice. */
  const announce = useCallback((text: string): void => {
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
  }, []);

  const send = useCallback(
    async (leave: LeaveRequestRow, consent: boolean): Promise<void> => {
      if (inFlight.current.has(leave.id)) return;
      inFlight.current.add(leave.id);
      setAnswering((current) => ({ ...current, [leave.id]: consent }));
      setAnswerNotes((current) => omitKey(current, leave.id));
      try {
        const done = await answerLeaveConsent(leave.id, consent);
        const answer = done?.answer ?? (consent ? 'GIVEN' : 'REFUSED');
        if (alive.current) {
          // Remembered over the list at once; the read after it is the gateway's own word.
          onPatch(leave.id, (row) => withConsentAnswer(row, { answer, state: done?.state }));
        }
        announce(t(answer === 'REFUSED' ? 'leave.consent.announceRefused' : 'leave.consent.announceGiven'));
        void reload().catch(() => undefined);
      } catch (answerFailure) {
        console.warn(`[Leave] Consent failed: ${answerFailure instanceof Error ? answerFailure.name : 'unknown'}`);
        if (isUnanswered(answerFailure)) {
          // No answer is no refusal: the gateway may have recorded it before the answer was lost, so the list says which.
          const rows = await withinTime(() => reload()).catch(() => undefined);
          const said = unansweredConsent(rows?.find((row) => row.id === leave.id), consent, answerFailure instanceof ApiError, t);
          if (alive.current && !said.recorded) setAnswerNotes((current) => ({ ...current, [leave.id]: said.text }));
          announce(said.text);
        } else {
          const failure = consentErrorText(answerFailure, t);
          if (alive.current) setAnswerNotes((current) => ({ ...current, [leave.id]: failure.text }));
          announce(failure.text);
          // The request has moved on without the guardian: the list says how.
          if (failure.moved) void reload().catch(() => undefined);
        }
      } finally {
        inFlight.current.delete(leave.id);
        if (alive.current) setAnswering((current) => omitKey(current, leave.id));
      }
    },
    [announce, onPatch, reload, t],
  );

  const onAnswer = useCallback(
    (leave: LeaveRequestRow, consent: boolean): void => {
      if (consent) {
        void send(leave, true);
        return;
      }
      // A no ends the request and cannot be taken back: asked once, with the words.
      Alert.alert(t('leave.consent.confirmTitle'), t('leave.consent.confirmBody', { name: childName(leave.studentId) }), [
        { text: t('leave.consent.confirmCancel'), style: 'cancel' },
        { text: t('leave.consent.confirmDecline'), style: 'destructive', onPress: () => void send(leave, false) },
      ]);
    },
    [childName, send, t],
  );

  const takeBack = useCallback(
    async (leave: LeaveRequestRow): Promise<void> => {
      if (inFlight.current.has(leave.id)) return;
      inFlight.current.add(leave.id);
      setWithdrawing((current) => ({ ...current, [leave.id]: true }));
      /** Null where the gateway's own answer did not come: nothing at all, or a 5xx, which a server on the way may have given. */
      let said: string | null;
      let serverError = false;
      try {
        await withdrawLeaveRequest(leave.id);
        // Over the list at once; the read after it is the gateway's own word.
        if (alive.current) onPatch(leave.id, (row) => ({ ...row, status: 'WITHDRAWN' }));
        said = t('leave.withdraw.done');
      } catch (failure) {
        console.warn(`[Leave] Withdrawal failed: ${failure instanceof Error ? failure.name : 'unknown'}`);
        serverError = failure instanceof ApiError && failure.status >= 500;
        said = isUnanswered(failure) ? null : withdrawErrorText(failure, t);
      }
      // An alert is heard on both platforms, and is still there when the row is not.
      if (said !== null) Alert.alert(t('leave.alertTitle'), said);
      // Read again whichever way it went: a refusal says the row is stale.
      // Within a time limit: the button is not busy for ever because the list never came.
      const rows = await withinTime(() => reload()).catch(() => undefined);
      // No answer is no refusal: the gateway may have taken it back before the answer was lost, so the list says which.
      if (said === null) {
        const status = rows?.find((row) => row.id === leave.id)?.status;
        // Still waiting after a 5xx: the connection is not what failed.
        Alert.alert(t('leave.alertTitle'), serverError && status === 'PENDING' ? t('leave.withdraw.failed') : unansweredWithdrawText(status, t));
      }
      inFlight.current.delete(leave.id);
      if (alive.current) setWithdrawing((current) => omitKey(current, leave.id));
    },
    [onPatch, reload, t],
  );

  const onWithdraw = useCallback(
    (leave: LeaveRequestRow): void => {
      const days = { from: leave.startDate.slice(0, 10), to: leave.endDate.slice(0, 10) };
      const body = own ? t('studentLeave.withdrawBody', days) : t('leave.withdraw.confirmBody', { name: childName(leave.studentId), ...days });
      Alert.alert(t('leave.withdraw.confirmTitle'), body, [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('leave.withdraw.confirm'), style: 'destructive', onPress: () => void takeBack(leave) },
      ]);
    },
    [childName, own, takeBack, t],
  );

  return (
    <>
      {leaves.map((leave) => (
        <LeaveRow
          key={leave.id}
          leave={leave}
          name={childName(leave.studentId)}
          own={own}
          answering={answering[leave.id]}
          note={answerNotes[leave.id] ?? null}
          onAnswer={onAnswer}
          mayWithdraw={leave.status === 'PENDING' && (own || leave.requestedById === me)}
          withdrawing={withdrawing[leave.id] === true}
          onWithdraw={onWithdraw}
        />
      ))}
    </>
  );
}

/**
 * One request in the list. The status, the decision and the note are the
 * list's old rows; the lines below them appear only for what the row carries:
 * the contact the family wrote, a flag for a late request, and the consent
 * (the guardian's own question, or where the request stands).
 */
function LeaveRow({
  leave,
  name,
  own,
  answering,
  note,
  onAnswer,
  mayWithdraw,
  withdrawing,
  onWithdraw,
}: {
  readonly leave: LeaveRequestRow;
  /** The child's name; empty on a pupil's own rows. */
  readonly name: string;
  /** A pupil of age's own request: the days head the row, and no name is said. */
  readonly own: boolean;
  /** The answer in the air (true: consent), undefined when none is. */
  readonly answering: boolean | undefined;
  readonly note: string | null;
  readonly onAnswer: (leave: LeaveRequestRow, consent: boolean) => void;
  /** The signed-in person may take it back: it still waits, and they filed it or it is about them. */
  readonly mayWithdraw: boolean;
  readonly withdrawing: boolean;
  readonly onWithdraw: (leave: LeaveRequestRow) => void;
}): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t } = useI18n();
  const consent = leave.consent;
  const from = leave.startDate.slice(0, 10);
  const to = leave.endDate.slice(0, 10);
  const busy = answering !== undefined;
  // The guardian's own question: only while the request still waits, whatever else the row says, and never a pupil's.
  const asked = !own && consent?.mine === 'WAITING' && leave.status === 'PENDING';
  const ended = leave.status === 'GUARDIAN_DECLINED' || consent?.state === 'REFUSED';
  // Where the request stands, for everyone but the guardian who is being asked or whose custody ended, and only while it waits:
  // a request the school has decided is no longer waiting for anyone (the gateway still answers WAITING for a rejected one whose
  // guardians never answered), as on the web.
  const standing =
    consent?.required !== true || leave.status !== 'PENDING' || asked || consent.mine === 'ENDED' || ended
      ? null
      : consent.state === 'WAITING'
        ? 'leave.consent.waiting'
        : // Not on the pupil's own row: the gateway waits for no guardian of a pupil of age, and answers GIVEN also where
          // one never answered.
          consent.state === 'GIVEN' && !own
          ? 'leave.consent.allGiven'
          : null;

  return (
    <View style={styles.leaveRow}>
      <View style={styles.leaveHeader}>
        <Text style={styles.leaveName}>{own ? `${from} – ${to}` : name}</Text>
        <Text style={[styles.leaveStatus, { color: colors[STATUS_TONE[leave.status] ?? 'neutral'] }]}>
          {t(`leave.status.${leave.status}`)}
        </Text>
      </View>
      {own ? null : <Text style={styles.leaveMeta}>{`${from} – ${to}`}</Text>}
      <Text style={styles.leaveReason}>{leave.reason}</Text>
      {deciderOf(leave) ? (
        <Text style={styles.leaveNote}>
          {t(deciderOf(leave) === 'MENTOR' ? 'leave.decidedByMentor' : 'leave.decidedByRektor')}
        </Text>
      ) : null}
      {leave.decisionNote ? (
        <Text style={styles.leaveNote}>{t('leave.note', { note: leave.decisionNote })}</Text>
      ) : null}
      {leave.contact ? (
        <Text style={styles.leaveNote}>
          {t('leave.contactRow', { name: leave.contact.name, phone: leave.contact.phone, relation: leave.contact.relation })}
        </Text>
      ) : null}
      {leave.shortNotice === true ? <Text style={styles.leaveNote}>{t('leave.flagged')}</Text> : null}
      {ended ? <Text style={styles.leaveNote}>{t('leave.guardianDeclined')}</Text> : null}
      {consent?.mine === 'GIVEN' ? <Text style={styles.leaveNote}>{t('leave.consent.mineGiven')}</Text> : null}
      {consent?.mine === 'REFUSED' ? <Text style={styles.leaveNote}>{t('leave.consent.mineRefused')}</Text> : null}
      {consent?.mine === 'ENDED' ? <Text style={styles.leaveNote}>{t('leave.consent.mineEnded')}</Text> : null}
      {standing !== null ? <Text style={styles.leaveNote}>{t(standing)}</Text> : null}
      {asked ? (
        <View style={styles.consentBox}>
          <Text style={styles.consentText}>{t('leave.consent.ask')}</Text>
          <View style={styles.consentButtons}>
            <TouchableOpacity
              style={[styles.consentButton, styles.consentAgree, busy && styles.disabled]}
              onPress={() => onAnswer(leave, true)}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={t('leave.consent.agreeA11y', { name, from, to })}
              accessibilityState={{ disabled: busy, busy: answering === true }}
            >
              {answering === true ? (
                <ActivityIndicator color={colors.onPrimary} />
              ) : (
                <Text style={styles.consentAgreeText}>{t('leave.consent.agree')}</Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.consentButton, styles.consentDecline, busy && styles.disabled]}
              onPress={() => onAnswer(leave, false)}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={t('leave.consent.declineA11y', { name, from, to })}
              accessibilityState={{ disabled: busy, busy: answering === false }}
            >
              {answering === false ? (
                <ActivityIndicator color={colors.primary} />
              ) : (
                <Text style={styles.consentDeclineText}>{t('leave.consent.decline')}</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
      {mayWithdraw ? (
        <TouchableOpacity
          style={[styles.withdrawButton, withdrawing && styles.disabled]}
          onPress={() => onWithdraw(leave)}
          disabled={withdrawing}
          accessibilityRole="button"
          accessibilityLabel={own ? t('studentLeave.withdrawA11y', { from, to }) : t('leave.withdraw.a11y', { name, from, to })}
          accessibilityState={{ disabled: withdrawing, busy: withdrawing }}
        >
          {withdrawing ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.withdrawText}>{t('leave.withdraw.button')}</Text>}
        </TouchableOpacity>
      ) : null}
      {/* Always mounted, so a screen reader that follows live regions says what became of the tap. */}
      <View accessibilityLiveRegion="polite" collapsable={false}>{note !== null ? <LeaveNote tone="danger" text={note} /> : null}</View>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  leaveRow: {
    backgroundColor: c.surface,
    borderColor: c.borderSubtle,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginBottom: 8,
  },
  leaveHeader: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8 },
  leaveName: { color: c.text, fontWeight: '600' },
  leaveStatus: { fontWeight: '700', fontSize: 12 },
  leaveMeta: { color: c.textMuted, fontSize: 12, marginTop: 2 },
  leaveReason: { color: c.text, marginTop: 4 },
  leaveNote: { color: c.textMuted, fontSize: 12, marginTop: 4 },
  consentBox: { borderColor: c.border, borderWidth: 1, borderRadius: 10, padding: 12, marginTop: 10 },
  consentText: { color: c.text, fontSize: 13, lineHeight: 19 },
  consentButtons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  consentButton: {
    flexGrow: 1,
    flexBasis: 120,
    minHeight: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  consentAgree: { backgroundColor: c.primary },
  consentAgreeText: { color: c.onPrimary, fontWeight: '700', textAlign: 'center' },
  consentDecline: { backgroundColor: c.surface, borderColor: c.primary, borderWidth: 1 },
  consentDeclineText: { color: c.primary, fontWeight: '700', textAlign: 'center' },
  withdrawButton: {
    alignSelf: 'flex-start',
    minHeight: 44,
    minWidth: 120,
    borderRadius: 10,
    borderColor: c.borderStrong,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    marginTop: 10,
  },
  withdrawText: { color: c.text, fontWeight: '700' },
  disabled: { opacity: DISABLED_OPACITY },
}));
