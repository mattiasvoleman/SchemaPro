import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { DISABLED_OPACITY, type Tone } from '../../theme/tokens';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { useNetwork } from '../../context/NetworkContext';
import { formatDateTime, formatDayHeading, shiftDate } from '../../i18n/format';
import type { MessageKey } from '../../i18n';
import { DateButton } from '../../components/DateButton';
import { Column } from '../../layout/Column';
import { READABLE_MAX } from '../../layout/responsive';
import { ApiError } from '../../services/api';
import {
  HOMEWORK_MAX,
  TOPIC_MAX,
  cleanText,
  fetchLessonLog,
  fieldsOfLog,
  logChanged,
  saveLessonLog,
  textLength,
  type LogFields,
  type LogLesson,
  type LogText,
} from '../../services/lessonLog';

/** A sentence the screen says, shown and read aloud. */
interface Said {
  readonly tone: Tone;
  readonly text: string;
}

/** Text typed and not saved, with the version it was typed over. */
interface Draft {
  readonly saved: LogText | null;
  readonly fields: LogFields;
}

/** The unsaved texts by lesson, for as long as the app runs: a look at another lesson loses nothing. */
interface Drafts {
  get(lessonId: string): Draft | undefined;
  set(lessonId: string, draft: Draft): unknown;
  delete(lessonId: string): unknown;
}

const NOTHING: LogFields = { topic: '', homework: '', due: null };

/**
 * Ämne och läxa: what the lesson was about and what is to be done by next
 * time, written from the register (the web's lesson page, its rules and its
 * sentences). The pupils on the lesson and their guardians read it. Who may
 * write is the gateway's answer; anybody else reads.
 *
 * NOTHING IS QUEUED. Without a network nothing is sent, and the text stays in
 * the fields.
 */
export function LessonLogScreen(): React.JSX.Element {
  const { authState } = useAuth();
  // Everything typed belongs to whoever is signed in: another person, on the same running app, starts with nothing.
  return <PersonsLessonLog key={authState.teacherId ?? 'none'} />;
}

function PersonsLessonLog(): React.JSX.Element {
  const params = useLocalSearchParams();
  const lessonId = typeof params.id === 'string' && params.id !== '' ? params.id : null;
  const drafts = useRef<Drafts>(new Map()).current;
  // A screen of its own for each lesson: nothing of one is shown under another's name.
  return <LessonLog key={lessonId ?? 'none'} lessonId={lessonId} drafts={drafts} />;
}

function LessonLog({ lessonId, drafts }: { readonly lessonId: string | null; readonly drafts: Drafts }): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const { networkState } = useNetwork();
  const router = useRouter();

  const [lesson, setLesson] = useState<LogLesson | null>(null);
  const [loadProblem, setLoadProblem] = useState<MessageKey | null>(lessonId === null ? 'lessonLog.notFound' : null);
  const [loading, setLoading] = useState(lessonId !== null);
  const [form, setForm] = useState<Draft>({ saved: null, fields: NOTHING });
  const [said, setSaid] = useState<Said | null>(null);
  const [saving, setSaving] = useState(false);
  const [retrying, setRetrying] = useState(false);
  /** Somebody else's text is there: offered to be read in place of what is typed. */
  const [stale, setStale] = useState(false);

  /** One save at a time: a second tap before the render is dropped. */
  const inFlight = useRef(false);
  const offline = useRef(false);
  offline.current = networkState.isConnected === false;
  /** The newest read: an older answer arriving late never replaces it. */
  const newest = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const say = useCallback((tone: Tone, text: string): void => {
    setSaid({ tone, text });
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
  }, []);

  const load = useCallback(async (): Promise<void> => {
    if (lessonId === null) return;
    const mine = ++newest.current;
    try {
      const view = await fetchLessonLog(lessonId);
      if (!alive.current || mine !== newest.current) return;
      setLesson(view);
      setLoadProblem(null);
      // What is typed and unsaved stands; otherwise the fields are what the school has.
      setForm(drafts.get(lessonId) ?? { saved: view.log, fields: fieldsOfLog(view.log) });
    } catch (error) {
      if (!alive.current || mine !== newest.current) return;
      const missing = error instanceof ApiError && (error.status === 403 || error.status === 404);
      setLoadProblem(missing ? 'lessonLog.notFound' : offline.current ? 'lessonLog.loadOffline' : 'lessonLog.loadFailed');
    } finally {
      if (alive.current && mine === newest.current) setLoading(false);
    }
  }, [lessonId, drafts]);

  // A tab stays mounted once opened: read again whenever it is seen. What was said is cleared on leaving, not on
  // coming back: a save that ends while the teacher is elsewhere is still there to be read.
  useFocusEffect(
    useCallback(() => {
      void load();
      return () => {
        setSaid(null);
        setStale(false);
      };
    }, [load]),
  );

  // What could not be read is said aloud too.
  useEffect(() => {
    if (!loading && loadProblem !== null && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t(loadProblem));
  }, [loading, loadProblem, t]);

  const { saved, fields } = form;
  const changed = logChanged(saved, fields);
  const topicTooLong = textLength(fields.topic) > TOPIC_MAX;
  const homeworkTooLong = textLength(fields.homework) > HOMEWORK_MAX;
  const noHomework = cleanText(fields.homework) === null;
  const removing = changed && cleanText(fields.topic) === null && noHomework;
  const blocked = saving || !changed || topicTooLong || homeworkTooLong;

  // Why Spara is off is said as a text becomes too long, not at every letter after that.
  useEffect(() => {
    if (topicTooLong && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t('lessonLog.topicTooLong', { max: TOPIC_MAX }));
  }, [topicTooLong, t]);
  useEffect(() => {
    if (homeworkTooLong && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t('lessonLog.homeworkTooLong', { max: HOMEWORK_MAX }));
  }, [homeworkTooLong, t]);

  /** Reads again after a read that failed. The sentence is taken away, so that it is said anew if this one fails too. */
  const retry = (): void => {
    setRetrying(true);
    setLoadProblem(null);
    void load().finally(() => {
      if (alive.current) setRetrying(false);
    });
  };

  const edit = (patch: Partial<LogFields>): void => {
    if (lessonId === null) return;
    const next = { saved, fields: { ...fields, ...patch } };
    setForm(next);
    if (logChanged(saved, next.fields)) drafts.set(lessonId, next);
    else drafts.delete(lessonId);
  };

  const save = async (): Promise<void> => {
    if (lessonId === null || inFlight.current || blocked) return;
    if (offline.current) {
      say('danger', t('lessonLog.offline'));
      return;
    }
    inFlight.current = true;
    setSaving(true);
    // The draft this save carries: one typed since, on the same lesson opened again, is not it.
    const sent = drafts.get(lessonId);
    setSaid(null);
    setStale(false);
    try {
      const outcome = await saveLessonLog(lessonId, saved, fields);
      if (outcome.kind === 'SAVED') {
        // A read still on its way may have been answered before this text was written: it is let go.
        newest.current += 1;
        if (drafts.get(lessonId) === sent) drafts.delete(lessonId);
        // A read that had failed is no longer the news: the lesson was just written to.
        setLoadProblem(null);
      }
      if (!alive.current) return;
      if (outcome.kind === 'SAVED') {
        setForm({ saved: outcome.log, fields: fieldsOfLog(outcome.log) });
        say('success', t(outcome.log === null ? 'lessonLog.removed' : 'lessonLog.saved'));
      } else if (outcome.kind === 'STALE') {
        setStale(true);
        say('warning', t('lessonLog.stale'));
      } else if (outcome.kind === 'REFUSED') {
        say('danger', t(outcome.message));
      } else {
        say('danger', t(outcome.kind === 'UNKNOWN' ? 'lessonLog.unknown' : 'lessonLog.notSaved'));
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setSaving(false);
    }
  };

  /** Drops what is typed for what the school has now. */
  const reread = (): void => {
    if (lessonId === null) return;
    drafts.delete(lessonId);
    setSaid(null);
    setStale(false);
    void load();
  };

  const leave = (): void => {
    const back = (): void => router.navigate('/(app)/attendance');
    // On its way already: nothing can be thrown away, so nothing is asked.
    if (lessonId === null || !changed || saving) {
      back();
      return;
    }
    Alert.alert(t('lessonLog.discardTitle'), t('lessonLog.discardBody'), [
      { text: t('lessonLog.stay'), style: 'cancel' },
      {
        text: t('lessonLog.discard'),
        style: 'destructive',
        onPress: () => {
          drafts.delete(lessonId);
          setForm({ saved, fields: fieldsOfLog(saved) });
          back();
        },
      },
    ]);
  };

  const written = saved
    ? saved.writtenBy
      ? t('lessonLog.writtenBy', { name: saved.writtenBy, when: formatDateTime(saved.updatedAt, locale) })
      : t('lessonLog.writtenAt', { when: formatDateTime(saved.updatedAt, locale) })
    : null;

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      {/* The keyboard: iOS insets the scroll; Android's window does not shrink for it, so the view around gives way. */}
      <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'android' ? 'height' : undefined}>
      <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Column max={READABLE_MAX}>
          <View style={styles.header}>
            <TouchableOpacity accessibilityRole="button" style={styles.back} onPress={leave}>
              <Text style={styles.backText}>{`‹ ${t('tabs.attendance')}`}</Text>
            </TouchableOpacity>
            <Text style={styles.headerTitle} accessibilityRole="header">
              {t('lessonLog.title')}
            </Text>
            {lesson !== null ? (
              <Text style={styles.hint}>
                {[
                  lesson.lesson.subject,
                  formatDayHeading(lesson.lesson.date, locale),
                  `${lesson.lesson.start}–${lesson.lesson.end}`,
                  lesson.lesson.groups.join(', '),
                  lesson.lesson.room,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            ) : null}
            {lesson?.lesson.status === 'CANCELLED' ? <Text style={styles.cancelled}>{t('common.cancelled')}</Text> : null}
          </View>

          {loading ? <ActivityIndicator size="large" color={colors.primary} style={styles.spinner} /> : null}

          {/* Always mounted, so a screen reader that follows live regions says what could not be read. */}
          <View accessibilityLiveRegion="polite" collapsable={false} style={styles.gutter}>
            {!loading && loadProblem !== null ? <Note said={{ tone: 'danger', text: t(loadProblem) }} /> : null}
          </View>
          {!loading && (loadProblem !== null || retrying) && lessonId !== null ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t('lessonLog.retry')}
              accessibilityState={{ disabled: retrying, busy: retrying }}
              style={[styles.action, styles.retry]}
              disabled={retrying}
              onPress={retry}
            >
              {retrying ? <ActivityIndicator color={colors.primary} /> : <Text style={styles.actionText}>{t('lessonLog.retry')}</Text>}
            </TouchableOpacity>
          ) : null}

          {lesson !== null && lesson.may.writeLog ? (
            <View style={styles.card}>
              <Text style={styles.hint}>{t('lessonLog.description')}</Text>

              <Text style={styles.label}>{t('lessonLog.topic')}</Text>
              <TextInput
                style={styles.input}
                accessibilityLabel={t('lessonLog.topic')}
                value={fields.topic}
                editable={!saving}
                onChangeText={(topic) => edit({ topic })}
              />
              {/* In the tree before the words are, so that a screen reader that follows live regions says them. */}
              <View accessibilityLiveRegion="polite" collapsable={false}>
                {topicTooLong ? <Text style={[styles.hint, styles.tooLong]}>{t('lessonLog.topicTooLong', { max: TOPIC_MAX })}</Text> : null}
              </View>
              {topicTooLong ? null : <Text style={styles.hint}>{t('lessonLog.topicHint', { max: TOPIC_MAX })}</Text>}

              <Text style={styles.label}>{t('lessonLog.homework')}</Text>
              <TextInput
                style={[styles.input, styles.multiline]}
                accessibilityLabel={t('lessonLog.homework')}
                value={fields.homework}
                editable={!saving}
                multiline
                onChangeText={(homework) => edit({ homework })}
              />
              <View accessibilityLiveRegion="polite" collapsable={false}>
                {homeworkTooLong ? <Text style={[styles.hint, styles.tooLong]}>{t('lessonLog.homeworkTooLong', { max: HOMEWORK_MAX })}</Text> : null}
              </View>
              {homeworkTooLong ? null : <Text style={styles.hint}>{t('lessonLog.homeworkHint', { max: HOMEWORK_MAX })}</Text>}

              {fields.due === null ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  style={[styles.action, styles.dueButton]}
                  disabled={saving}
                  onPress={() => edit({ due: shiftDate(lesson.lesson.date, 7) })}
                >
                  <Text style={styles.actionText}>{t('lessonLog.addDue')}</Text>
                </TouchableOpacity>
              ) : (
                <View style={styles.dueBox}>
                  <DateButton label={t('lessonLog.due')} value={fields.due} min={lesson.lesson.date} disabled={saving} onChange={(due) => edit({ due })} />
                  <TouchableOpacity accessibilityRole="button" style={[styles.action, styles.dueButton]} disabled={saving} onPress={() => edit({ due: null })}>
                    <Text style={styles.actionText}>{t('lessonLog.removeDue')}</Text>
                  </TouchableOpacity>
                </View>
              )}
              <Text style={styles.hint}>
                {t(fields.due !== null && noHomework ? 'lessonLog.dueNeedsText' : 'lessonLog.dueHint')}
              </Text>

              <View accessibilityLiveRegion="polite" collapsable={false}>{said !== null ? <Note said={said} /> : null}</View>
              {stale ? (
                <TouchableOpacity accessibilityRole="button" style={[styles.action, styles.dueButton]} onPress={reread}>
                  <Text style={styles.actionText}>{t('lessonLog.reread')}</Text>
                </TouchableOpacity>
              ) : null}

              <TouchableOpacity
                accessibilityRole="button"
                // Named also while it shows nothing but the spinner.
                accessibilityLabel={t(removing ? 'lessonLog.remove' : 'lessonLog.save')}
                accessibilityState={{ disabled: blocked, busy: saving }}
                style={[styles.submit, blocked && styles.disabled]}
                disabled={blocked}
                onPress={() => void save()}
              >
                {saving ? (
                  <ActivityIndicator color={colors.onPrimary} />
                ) : (
                  <Text style={styles.submitText}>{t(removing ? 'lessonLog.remove' : 'lessonLog.save')}</Text>
                )}
              </TouchableOpacity>
              {written !== null ? <Text style={styles.hint}>{written}</Text> : null}
              <Text style={styles.hint}>{t('lessonLog.notAMessage')}</Text>
            </View>
          ) : null}

          {lesson !== null && !lesson.may.writeLog ? (
            <View style={styles.card}>
              <Text style={styles.hint}>{t('lessonLog.readOnly')}</Text>
              {lesson.log === null ? <Text style={styles.text}>{t('lessonLog.empty')}</Text> : null}
              {lesson.log?.topic ? (
                <View>
                  <Text style={styles.label}>{t('lessonLog.topic')}</Text>
                  <Text style={styles.text}>{lesson.log.topic}</Text>
                </View>
              ) : null}
              {lesson.log?.homework ? (
                <View>
                  <Text style={styles.label}>{t('lessonLog.homework')}</Text>
                  <Text style={styles.text}>{lesson.log.homework}</Text>
                  {lesson.log.homeworkDueDate ? (
                    <Text style={styles.hint}>{t('lessonLog.dueBy', { date: formatDayHeading(lesson.log.homeworkDueDate, locale) })}</Text>
                  ) : null}
                </View>
              ) : null}
              {written !== null ? <Text style={styles.hint}>{written}</Text> : null}
            </View>
          ) : null}
          <View style={styles.footerSpace} />
        </Column>
      </ScrollView>
      </KeyboardAvoidingView>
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
  keyboard: { flex: 1 },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8 },
  back: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingRight: 16 },
  backText: { color: c.primary, fontSize: 15, fontWeight: '600' },
  headerTitle: { color: c.text, fontSize: 22, fontWeight: '700' },
  spinner: { marginVertical: 24 },
  gutter: { paddingHorizontal: 16 },
  text: { color: c.text, fontSize: 15, lineHeight: 22, marginBottom: 8 },
  card: {
    backgroundColor: c.surface,
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginTop: 8,
  },
  label: { color: c.textMuted, fontSize: 12, marginBottom: 6, marginTop: 14 },
  hint: { color: c.textMuted, fontSize: 13, lineHeight: 18, marginTop: 6 },
  tooLong: { color: c.danger, fontWeight: '600' },
  cancelled: { color: c.danger, fontSize: 14, fontWeight: '700', marginTop: 4 },
  input: {
    backgroundColor: c.background,
    borderColor: c.borderStrong,
    borderWidth: 1,
    borderRadius: 10,
    color: c.text,
    fontSize: 15,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  multiline: { minHeight: 110, textAlignVertical: 'top' },
  dueBox: { marginTop: 10 },
  dueButton: { alignSelf: 'flex-start', marginTop: 12 },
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
  retry: { alignSelf: 'flex-start', marginHorizontal: 16, marginTop: 8 },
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
  footerSpace: { height: 32 },
}));
