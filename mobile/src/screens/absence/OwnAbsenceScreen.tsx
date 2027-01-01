import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, Platform, RefreshControl, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { DISABLED_OPACITY, type Tone } from '../../theme/tokens';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { useNetwork } from '../../context/NetworkContext';
import { localDate, shiftDate } from '../../i18n/format';
import type { MessageKey } from '../../i18n';
import { DateButton } from '../../components/DateButton';
import { SchoolContactCard } from '../../components/SchoolContactCard';
import { TimeButton } from '../../components/TimeButton';
import { Column } from '../../layout/Column';
import { READABLE_MAX } from '../../layout/responsive';
import {
  MAX_ABSENCE_DAYS,
  endProblem,
  fetchOwnAbsences,
  fetchReasons,
  fetchSelfReport,
  fieldsOfAbsence,
  mayWithdraw,
  offeredReasons,
  periodText,
  preselectedReason,
  reasonName,
  sendEnd,
  sendReport,
  sendWithdraw,
  type AbsenceFields,
  type AbsenceReason,
  type ChangeOutcome,
  type OwnAbsence,
} from '../../services/ownAbsence';

/** A sentence the screen says, shown and read aloud. */
interface Said {
  readonly tone: Tone;
  readonly text: string;
}

/** A day and a clock, as the two pickers hold them. */
interface Moment {
  readonly date: string;
  readonly time: string;
}

/**
 * The end being chosen. Left at what it opened with, it is the moment of asking: the fields hold whole minutes and
 * time passes, so choosing the time that already stands there changes nothing.
 */
interface Ending extends Moment {
  readonly id: string;
  readonly opened: Moment;
}

/** Sends one change of a registered absence and says how it went. */
interface Send {
  (): Promise<ChangeOutcome>;
}

const two = (value: number): string => String(value).padStart(2, '0');

/** Where a part of a day starts when nothing says otherwise. */
const MORNING = '08:00';

/** Where it ends: noon, or an hour after a start too late for that, never past the clock's last step unless the start is there. */
function defaultEnd(start: string | null): string {
  if (start === null) return '12:00';
  const hour = Number(start.slice(0, 2)) + 1;
  const later = hour > 23 ? '23:55' : `${two(hour)}:${start.slice(3, 5)}`;
  // No step of five is after the last one: the last minute of the day is.
  if (later <= start) return '23:59';
  return later > '12:00' ? later : '12:00';
}

/** How a read went: a newer one that took over says for itself. */
type Read = 'read' | 'failed' | 'superseded';

/** Now, in the steps of five the clock offers. */
function fiveMinuteClock(at: Date): string {
  return `${two(at.getHours())}:${two(at.getMinutes() - (at.getMinutes() % 5))}`;
}

/** The instant of a day and a time on the phone's clock. */
function instantOf(date: string, time: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  return new Date(year!, month! - 1, day!, hour!, minute!);
}

/**
 * Jag är sjuk: the teacher's own absence, reported in the morning from the
 * phone, with the current and coming ones below, to end early or to withdraw
 * (the web's /teacher/franvaro, its rules and its sentences). Offered to a
 * teacher and to an administrator who teaches; where the school does not let
 * teachers report, it says whom to tell instead.
 *
 * NOTHING IS SENT WITHOUT A NETWORK, and nothing is queued: the form stays and
 * says to call the school. The receipt says that the report is registered and
 * for when, and never that somebody has been told.
 */
export function OwnAbsenceScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { authState } = useAuth();
  const { t, locale } = useI18n();
  const { networkState } = useNetwork();
  const router = useRouter();
  const userId = authState.teacherId;
  const admin = authState.role === 'SCHOOL_ADMIN';

  /** Null until the school's answer is in, and when it could not be had. */
  const [selfReport, setSelfReport] = useState<boolean | null>(null);
  const [loadProblem, setLoadProblem] = useState<MessageKey | null>(null);
  const [reasons, setReasons] = useState<AbsenceReason[]>([]);
  const [absences, setAbsences] = useState<OwnAbsence[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Null until picked: today.
  const [fromPick, setFromPick] = useState<string | null>(null);
  const [toPick, setToPick] = useState<string | null>(null);
  const [partDay, setPartDay] = useState(false);
  // Undefined until chosen: see `startTime` below. Null: no start, it is absent from the first day's beginning.
  const [startPick, setStartPick] = useState<string | null | undefined>(undefined);
  /** The clock when a start was last asked for. */
  const [askedAt, setAskedAt] = useState(MORNING);
  // Null: no end, it is absent to the last day's end. Undefined: an end is asked for and none chosen: see `endTime` below.
  const [endPick, setEndPick] = useState<string | null | undefined>(null);
  // Undefined until chosen: the school's "Sjukdom". Null: "Ange inte".
  const [reasonPick, setReasonPick] = useState<string | null | undefined>(undefined);

  const [formSaid, setFormSaid] = useState<Said | null>(null);
  const [listSaid, setListSaid] = useState<Said | null>(null);
  const [sending, setSending] = useState(false);
  const [ending, setEnding] = useState<Ending | null>(null);
  const [changing, setChanging] = useState<string | null>(null);
  /** A pull to refresh that did not get through: what is shown is from before. */
  const [refreshFailed, setRefreshFailed] = useState(false);

  /** The school's answer as last had. A re-read that fails leaves it: the form, and what was said in it, stay. */
  const lastSelfReport = useRef<boolean | null>(null);
  /** The newest read: an older answer arriving late never replaces it. */
  const newest = useRef(0);
  /** One request that writes at a time: a second tap before the render is dropped. */
  const inFlight = useRef(false);
  const offline = useRef(false);
  offline.current = networkState.isConnected === false;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async (): Promise<Read> => {
    if (!userId) {
      setLoading(false);
      return 'superseded';
    }
    const mine = ++newest.current;
    const [allowed, offered, own] = await Promise.allSettled([fetchSelfReport(), fetchReasons(), fetchOwnAbsences(userId)]);
    if (!alive.current || mine !== newest.current) return 'superseded';
    if (allowed.status === 'fulfilled') lastSelfReport.current = allowed.value;
    setSelfReport(lastSelfReport.current);
    setLoadProblem(lastSelfReport.current !== null ? null : offline.current ? 'absence.loadOffline' : 'absence.loadFailed');
    if (offered.status === 'fulfilled') setReasons(offered.value);
    setAbsences(own.status === 'fulfilled' ? own.value : null);
    setLoading(false);
    if (allowed.status !== 'fulfilled' || own.status !== 'fulfilled') return 'failed';
    setRefreshFailed(false);
    return 'read';
  }, [userId]);

  // A tab stays mounted once opened: read again whenever it is seen. What was said is forgotten on LEAVING it, so the
  // answer to something sent just before is there on the way back.
  useFocusEffect(
    useCallback(() => {
      void load();
      return () => {
        setFormSaid(null);
        setListSaid(null);
        setEnding(null);
        setRefreshFailed(false);
      };
    }, [load]),
  );

  // The network is back: read what could not be read without it.
  const connected = networkState.isConnected;
  const wasOffline = useRef(false);
  useEffect(() => {
    if (connected === false) {
      wasOffline.current = true;
    } else if (connected === true && wasOffline.current) {
      wasOffline.current = false;
      void load();
    }
  }, [connected, load]);

  const onRefresh = useCallback((): void => {
    setRefreshing(true);
    setRefreshFailed(false);
    void load().then((read) => {
      if (!alive.current) return;
      setRefreshing(false);
      // Where the school's answer was never had, `loadProblem` says so already.
      if (read !== 'failed' || lastSelfReport.current === null) return;
      setRefreshFailed(true);
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t('absence.refreshFailed'));
    });
  }, [load, t]);

  /** iOS has no live regions: it is told. Android reads the region the sentence appears in, and is not told twice. */
  const say = useCallback((where: (said: Said) => void, tone: Tone, text: string): void => {
    where({ tone, text });
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
  }, []);

  // What could not be read is said aloud too: it is where "ring the school" stands.
  useEffect(() => {
    if (!loading && loadProblem !== null && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t(loadProblem));
  }, [loading, loadProblem, t]);

  // The phone's day; the gateway holds the report to the school's.
  const today = localDate();
  const from = fromPick !== null && fromPick > today ? fromPick : today;
  const to = toPick !== null && toPick > from ? toPick : from;
  // A part of today begins now for somebody who goes home during the day; any other in the morning.
  const startTime = startPick !== undefined ? startPick : from === today && askedAt > MORNING ? askedAt : MORNING;
  // An end nobody has chosen follows the start, on the day they share.
  const endTime = endPick !== undefined ? endPick : defaultEnd(from === to ? startTime : null);
  const offered = offeredReasons(reasons);
  const reasonId = reasonPick === undefined ? preselectedReason(reasons) : reasonPick;

  // A last day the first is moved past is forgotten, so it does not come back when the first is moved back.
  const pickFrom = useCallback((value: string): void => {
    setFromPick(value);
    setToPick((last) => (last !== null && value > last ? null : last));
  }, []);

  const submit = useCallback(async (): Promise<void> => {
    if (!userId || inFlight.current) return;
    const fields: AbsenceFields = {
      from,
      to,
      startTime: partDay ? startTime : null,
      endTime: partDay ? endTime : null,
    };
    if (partDay && (fields.startTime === null ? fields.endTime === null : from === to && fields.endTime !== null && fields.endTime <= fields.startTime)) {
      say(setFormSaid, 'danger', t('absence.needTime'));
      return;
    }
    if (offline.current) {
      say(setFormSaid, 'danger', t('absence.offline'));
      return;
    }
    inFlight.current = true;
    setSending(true);
    setFormSaid(null);
    try {
      const outcome = await sendReport({ userId, ...fields, reasonId });
      if (!alive.current) return;
      if (outcome.kind === 'REGISTERED') {
        setFromPick(null);
        setToPick(null);
        setPartDay(false);
        setStartPick(undefined);
        setReasonPick(undefined);
        say(setFormSaid, 'success', t('absence.registered', { period: periodText(fields, locale) }));
      } else if (outcome.kind === 'ALREADY') {
        const other = absences?.find((absence) => absence.id === outcome.otherId);
        const sentences = [t('absence.already', { period: periodText(outcome.fields, locale) })];
        if (other) sentences.push(t('absence.alreadyBelow'));
        sentences.push(t(other && selfReport && mayWithdraw(other, Date.now()) ? 'absence.alreadyWithdraw' : 'absence.alreadyCall'));
        say(setFormSaid, 'warning', sentences.join(' '));
      } else if (outcome.kind === 'REFUSED') {
        if (outcome.message === 'absence.reasonGone') setReasonPick(undefined);
        say(setFormSaid, 'danger', t(outcome.message));
      } else {
        say(setFormSaid, 'danger', t(outcome.kind === 'UNKNOWN' ? 'absence.unknown' : 'absence.notRegistered'));
      }
      await load();
    } finally {
      inFlight.current = false;
      if (alive.current) setSending(false);
    }
  }, [userId, from, to, partDay, startTime, endTime, reasonId, absences, selfReport, locale, load, say, t]);

  /** One change of a registered absence, said when it is over. */
  const change = useCallback(
    async (id: string, done: MessageKey, send: Send): Promise<void> => {
      if (inFlight.current) return;
      if (offline.current) {
        say(setListSaid, 'danger', t('absence.changeOffline'));
        return;
      }
      inFlight.current = true;
      setChanging(id);
      setListSaid(null);
      try {
        const outcome = await send();
        if (!alive.current) return;
        if (outcome.kind === 'DONE') {
          setEnding(null);
          say(setListSaid, 'success', t(done));
        } else if (outcome.kind === 'REFUSED') {
          say(setListSaid, 'danger', t(outcome.message));
        } else {
          say(setListSaid, 'danger', t(outcome.kind === 'UNKNOWN' ? 'absence.changeUnknown' : 'absence.changeNotDone'));
        }
        await load();
      } finally {
        inFlight.current = false;
        if (alive.current) setChanging(null);
      }
    },
    [load, say, t],
  );

  const confirmEnd = useCallback(
    (absence: OwnAbsence, chosen: Ending): void => {
      if (!userId) return;
      const now = new Date();
      const changed = chosen.date !== chosen.opened.date || chosen.time !== chosen.opened.time;
      const at = changed ? instantOf(chosen.date, chosen.time) : now;
      const problem = endProblem(absence, at, now);
      if (problem) {
        say(setListSaid, 'danger', t(problem));
        return;
      }
      const decided = admin ? 'absence.adminHasDecisions' : 'absence.endHasDecisions';
      void change(absence.id, 'absence.ended', () => sendEnd(userId, absence, at, decided));
    },
    [userId, admin, change, say, t],
  );

  const confirmWithdraw = useCallback(
    (absence: OwnAbsence): void => {
      if (!userId) return;
      Alert.alert(t('absence.withdrawTitle'), t('absence.withdrawBody'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('absence.withdraw'),
          style: 'destructive',
          onPress: () => {
            const decided = admin ? 'absence.adminHasDecisions' : 'absence.withdrawHasDecisions';
            void change(absence.id, 'absence.withdrawn', () => sendWithdraw(userId, absence.id, decided));
          },
        },
      ]);
    },
    [userId, admin, change, t],
  );

  const chip = (key: string, label: string, selected: boolean, press: () => void): React.JSX.Element => (
    <TouchableOpacity
      key={key}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={press}
      style={[styles.chip, selected && styles.chipActive]}
    >
      <Text style={[styles.chipText, selected && styles.chipTextActive]}>{label}</Text>
    </TouchableOpacity>
  );

  /** A start is asked for: the default it gets is of this moment. */
  const askForStart = (): void => {
    setAskedAt(fiveMinuteClock(new Date()));
    setStartPick((pick) => (pick === null ? undefined : pick));
  };

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <ScrollView
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
        }
      >
        <Column max={READABLE_MAX}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="button" style={styles.back} onPress={() => router.navigate('/(app)/schedule')}>
              <Text style={styles.backText}>{`‹ ${t('tabs.schedule')}`}</Text>
            </TouchableOpacity>
            <Text style={styles.headerTitle} accessibilityRole="header">
              {t('absence.title')}
            </Text>
          </View>

          {loading ? <ActivityIndicator size="large" color={colors.primary} style={styles.spinner} /> : null}

          {/* Always mounted, so a screen reader that follows live regions says what could not be read. */}
          <View accessibilityLiveRegion="polite" collapsable={false} style={styles.gutter}>
            {!loading && loadProblem !== null ? <Note said={{ tone: 'danger', text: t(loadProblem) }} /> : null}
            {refreshFailed && loadProblem === null ? <Note said={{ tone: 'warning', text: t('absence.refreshFailed') }} /> : null}
          </View>

          {selfReport === false ? <Text style={[styles.text, styles.gutter]}>{t('absence.selfReportOff')}</Text> : null}

          {selfReport === true ? (
            <View style={styles.card}>
              <Text style={styles.hint}>{t('absence.intro')}</Text>
              <View style={styles.chipRow}>
                {chip('whole', t('absence.wholeDay'), !partDay, () => setPartDay(false))}
                {chip('part', t('absence.partDay'), partDay, () => {
                  if (!partDay) askForStart();
                  setPartDay(true);
                })}
              </View>
              <DateButton label={t('absence.from')} value={from} min={today} onChange={pickFrom} />
              <DateButton label={t('absence.to')} value={to} min={from} max={shiftDate(from, MAX_ABSENCE_DAYS - 1)} onChange={setToPick} />
              {partDay ? (
                <View>
                  <View style={styles.chipRow}>
                    {chip('start', t('absence.startsDuring'), startTime !== null, () => (startTime === null ? askForStart() : setStartPick(null)))}
                    {chip('end', t('absence.endsDuring'), endTime !== null, () => setEndPick(endTime === null ? undefined : null))}
                  </View>
                  {startTime !== null ? (
                    <TimeButton label={t(from === to ? 'absence.startTime' : 'absence.startTimeFirst')} value={startTime} onChange={setStartPick} />
                  ) : null}
                  {endTime !== null ? (
                    <TimeButton label={t(from === to ? 'absence.endTime' : 'absence.endTimeLast')} value={endTime} onChange={setEndPick} />
                  ) : null}
                </View>
              ) : null}
              <Text style={styles.label}>{t('absence.reason')}</Text>
              <View style={styles.chipRow}>
                {chip('none', t('absence.noReason'), reasonId === null, () => setReasonPick(null))}
                {offered.map((reason) => chip(reason.id, reasonName(reason, t), reasonId === reason.id, () => setReasonPick(reason.id)))}
              </View>
              <Text style={styles.hint}>{t('absence.privacy')}</Text>
              <View accessibilityLiveRegion="polite" collapsable={false}>{formSaid !== null ? <Note said={formSaid} /> : null}</View>
              <TouchableOpacity
                accessibilityRole="button"
                // Named also while it shows nothing but the spinner.
                accessibilityLabel={t('absence.send')}
                accessibilityState={{ disabled: sending, busy: sending }}
                style={[styles.submit, sending && styles.disabled]}
                disabled={sending}
                onPress={() => void submit()}
              >
                {sending ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.submitText}>{t('absence.send')}</Text>}
              </TouchableOpacity>
            </View>
          ) : null}

          {/* Where "ring the school" is said: beside the form, and where there is none. */}
          {!loading ? <SchoolContactCard staff /> : null}

          {!loading ? (
            <View>
              <Text style={[styles.sectionTitle, styles.gutter]} accessibilityRole="header">
                {t('absence.mine')}
              </Text>
              <View accessibilityLiveRegion="polite" collapsable={false} style={styles.gutter}>
                {listSaid !== null ? <Note said={listSaid} /> : null}
              </View>
              {absences === null ? <Text style={[styles.text, styles.gutter]}>{t('absence.listFailed')}</Text> : null}
              {absences !== null && absences.length === 0 ? <Text style={[styles.text, styles.gutter]}>{t('absence.none')}</Text> : null}
              {(absences ?? []).map((absence) => {
                const period = periodText(fieldsOfAbsence(absence), locale);
                const chosen = ending !== null && ending.id === absence.id ? ending : null;
                const busy = changing !== null;
                return (
                  <View key={absence.id} style={styles.row}>
                    <Text style={styles.rowTitle}>{period}</Text>
                    <Text style={styles.hint}>
                      {absence.reasonId === null
                        ? t('absence.reasons.NONE')
                        : reasonName(reasons.find((reason) => reason.id === absence.reasonId), t)}
                    </Text>
                    {selfReport === true ? (
                      <View style={styles.actions}>
                        {absence.phase === 'ONGOING' && chosen === null ? (
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={t('absence.endA11y', { period })}
                            accessibilityState={{ disabled: busy }}
                            disabled={busy}
                            style={[styles.action, busy && styles.disabled]}
                            onPress={() => {
                              setListSaid(null);
                              const opened = { date: localDate(), time: fiveMinuteClock(new Date()) };
                              setEnding({ id: absence.id, ...opened, opened });
                            }}
                          >
                            <Text style={styles.actionText}>{t('absence.end')}</Text>
                          </TouchableOpacity>
                        ) : null}
                        {mayWithdraw(absence, Date.now()) ? (
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={t('absence.withdrawA11y', { period })}
                            accessibilityState={{ disabled: busy }}
                            disabled={busy}
                            style={[styles.action, busy && styles.disabled]}
                            onPress={() => confirmWithdraw(absence)}
                          >
                            <Text style={styles.actionText}>{t('absence.withdraw')}</Text>
                          </TouchableOpacity>
                        ) : null}
                        {changing === absence.id ? <ActivityIndicator color={colors.primary} /> : null}
                      </View>
                    ) : null}
                    {chosen !== null ? (
                      <View style={styles.endBox}>
                        <Text style={styles.rowTitle}>{t('absence.endTitle')}</Text>
                        <DateButton
                          label={t('absence.endDay')}
                          value={chosen.date}
                          min={today}
                          max={fieldsOfAbsence(absence).to}
                          onChange={(date) => setEnding({ ...chosen, date })}
                        />
                        <TimeButton label={t('absence.endClock')} value={chosen.time} onChange={(time) => setEnding({ ...chosen, time })} />
                        <View style={styles.actions}>
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityState={{ disabled: busy }}
                            disabled={busy}
                            style={[styles.action, busy && styles.disabled]}
                            onPress={() => confirmEnd(absence, chosen)}
                          >
                            <Text style={styles.actionText}>{t('absence.endConfirm')}</Text>
                          </TouchableOpacity>
                          <TouchableOpacity accessibilityRole="button" style={styles.action} onPress={() => setEnding(null)}>
                            <Text style={styles.actionText}>{t('common.cancel')}</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : null}
          <View style={styles.footerSpace} />
        </Column>
      </ScrollView>
    </SafeAreaView>
  );
}

/** A sentence in a tone's tint and ink, with its words doing the work as the colour does. */
function Note({ said }: { readonly said: Said }): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  return (
    <View style={[styles.note, { backgroundColor: colors.toneTint[said.tone], borderColor: colors[said.tone] }]} accessibilityRole="alert">
      <Text style={[styles.noteText, { color: colors[said.tone] }]}>{said.text}</Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  back: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingRight: 16 },
  backText: { color: c.primary, fontSize: 15, fontWeight: '600' },
  headerTitle: { color: c.text, fontSize: 22, fontWeight: '700' },
  spinner: { marginVertical: 24 },
  gutter: { paddingHorizontal: 16 },
  text: { color: c.text, fontSize: 15, lineHeight: 22, marginBottom: 12 },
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
  hint: { color: c.textMuted, fontSize: 13, lineHeight: 18, marginTop: 4 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  chip: {
    minHeight: 44,
    justifyContent: 'center',
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipActive: { backgroundColor: c.primary, borderColor: c.primary },
  chipText: { color: c.textMuted, fontSize: 14 },
  chipTextActive: { color: c.onPrimary, fontWeight: '600' },
  note: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginTop: 12, marginBottom: 4 },
  noteText: { fontSize: 14, fontWeight: '600', lineHeight: 20 },
  submit: {
    backgroundColor: c.primary,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    marginTop: 16,
  },
  submitText: { color: c.onPrimary, fontWeight: '700', fontSize: 16 },
  disabled: { opacity: DISABLED_OPACITY },
  sectionTitle: { color: c.text, fontSize: 16, fontWeight: '700', marginBottom: 8 },
  row: {
    backgroundColor: c.surface,
    borderColor: c.borderSubtle,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginBottom: 8,
  },
  rowTitle: { color: c.text, fontWeight: '600' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 10 },
  action: {
    minHeight: 44,
    justifyContent: 'center',
    borderColor: c.primary,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  actionText: { color: c.primary, fontWeight: '700' },
  endBox: { borderColor: c.border, borderWidth: 1, borderRadius: 10, padding: 12, marginTop: 10 },
  footerSpace: { height: 32 },
}));
