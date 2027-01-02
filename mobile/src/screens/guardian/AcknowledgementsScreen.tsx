import React, { useCallback, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  FlatList,
  Platform,
  RefreshControl,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { DISABLED_OPACITY, type Tone } from '../../theme/tokens';
import { useI18n } from '../../context/LocaleContext';
import { useAcknowledgements } from '../../hooks/useAcknowledgements';
import { formatDateTime } from '../../i18n/format';
import type { Locale } from '../../i18n';
import { useColumnLayout } from '../../layout/responsive';
import { allOfAge, noteOf, waitingCount, type AckMine, type ConfirmOutcome } from '../../services/acknowledgements';

// ─────────────────────────────────────────────────────────────────────────────
// Meddelanden (Kvittens, F4), the guardian's side of "please confirm that you
// have read this". The school asks the guardians of one or more pupils; this
// lists the messages that concern the signed-in guardian's own children,
// newest first, each with one button. After the tap the card says when it was
// confirmed.
//
// A QUESTION ABOUT A CONSENT is answered, not confirmed: "Jag samtycker" or
// "Jag samtycker inte". The card then says which and when, and until the school
// ends the list the answer can be changed, after a question of its own. An
// ended one shows the answer given and takes no other.
//
// What the screen never says: whether the OTHER guardian of a child has
// confirmed. The gateway sends only the signed-in person's own row, and the
// rule is worded as the school's request, not as a count: "all guardians" or
// "one of you is enough".
//
// A confirmation or an answer is sent live and never queued
// (services/acknowledgements.ts): a phone with no network is told so, and the
// buttons stay.
//
// The list comes in pages. While the gateway has an older page the summary
// counts only the messages in hand and says so ("Minst 2 ...", "Fler
// meddelanden finns"), and "Visa äldre" under the last card asks for the next.
// A page that fails says so there and keeps every card above it.
// ─────────────────────────────────────────────────────────────────────────────

export function AcknowledgementsScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const { gutter } = useColumnLayout();
  const state = useAcknowledgements();
  const { confirm, answer } = state;

  const onConfirm = useCallback(
    async (item: AckMine): Promise<void> => {
      const outcome = await confirm(item.id);
      // Android reads the card's live region when its button turns into the
      // confirmation, and a note's when one comes; iOS has no live regions, so
      // it is told, in the words the screen shows. Not both: a screen reader
      // would say it twice.
      if (outcome && Platform.OS === 'ios') {
        const said = outcome.kind === 'CONFIRMED' ? t('acks.confirmedAnnounce', { title: item.title }) : noteOf(outcome, t)?.text;
        if (said) AccessibilityInfo.announceForAccessibility(said);
      }
    },
    [confirm, t],
  );

  const onAnswer = useCallback(
    async (item: AckMine, yes: boolean): Promise<void> => {
      const outcome = await answer(item.id, yes, yes && item.answer === 'NO');
      if (outcome && Platform.OS === 'ios') {
        const taken = outcome.kind === 'CONFIRMED' || outcome.kind === 'DECLINED';
        const said = taken ? t('acks.answeredAnnounce', { title: item.title }) : noteOf(outcome, t, true)?.text;
        if (said) AccessibilityInfo.announceForAccessibility(said);
      }
    },
    [answer, t],
  );

  // A change takes back what was said, so it is asked first.
  const onChange = useCallback(
    (item: AckMine): void => {
      const toYes = item.answer === 'NO';
      Alert.alert(t(toYes ? 'acks.changeToYesTitle' : 'acks.changeToNoTitle'), t(toYes ? 'acks.changeToYes' : 'acks.changeToNo'), [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t(toYes ? 'acks.consentYes' : 'acks.consentNo'), style: toYes ? 'default' : 'destructive', onPress: () => void onAnswer(item, toYes) },
      ]);
    },
    [onAnswer, t],
  );

  if (state.isLoading) {
    return (
      <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      </SafeAreaView>
    );
  }

  const waiting = waitingCount(state.items);
  // With a consent question among them, what waits is not only confirmations.
  const asks = state.items.some((item) => item.consent);
  const subtitle = state.hasNextPage
    ? waiting > 0
      ? t(asks ? 'acks.subtitleAnswerWaitingMore' : 'acks.subtitleWaitingMore', { count: waiting })
      : t(asks ? 'acks.subtitleAnswerNoneMore' : 'acks.subtitleNoneMore')
    : waiting > 0
      ? t(asks ? 'acks.subtitleAnswerWaiting' : 'acks.subtitleWaiting', { count: waiting })
      : t(asks ? 'acks.subtitleAnswerNone' : 'acks.subtitleNone');
  const failedFirst = state.problem !== null && !state.hasLoaded;
  const stale = state.stale ? noteOf(state.stale.outcome, t, state.stale.answering) : null;

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <View style={[styles.header, { paddingHorizontal: gutter }]}>
        <Text style={styles.headerTitle} accessibilityRole="header">
          {t('acks.title')}
        </Text>
        <Text style={styles.headerSubtitle}>{subtitle}</Text>
        {state.hasNextPage ? <Text style={styles.headerSubtitle}>{t('acks.moreExist')}</Text> : null}
      </View>

      {state.problem !== null && state.hasLoaded ? (
        <Text
          style={[styles.problem, { paddingHorizontal: gutter, color: state.problem === 'OFFLINE' ? colors.warning : colors.danger }]}
          accessibilityRole="alert"
        >
          {state.problem === 'OFFLINE' ? t('acks.problemOffline') : t('acks.problemFailed')}
        </Text>
      ) : null}

      {/* The message the person tried to confirm or answer has moved on without them.
          It is above the list, not on a card: the card may be gone by now. */}
      {stale ? (
        <View style={{ paddingHorizontal: gutter }}>
          <Note tone={stale.tone} text={stale.text} />
        </View>
      ) : null}

      <FlatList<AckMine>
        data={state.items}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl
            refreshing={state.isRefreshing}
            onRefresh={state.refresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={colors.surface}
          />
        }
        renderItem={({ item }) => (
          <AckCard
            item={item}
            locale={locale}
            sending={state.pending.has(item.id)}
            failure={state.failures[item.id]}
            onConfirm={() => void onConfirm(item)}
            onAnswer={(yes) => void onAnswer(item, yes)}
            onChange={() => onChange(item)}
          />
        )}
        ListFooterComponent={
          state.hasNextPage ? (
            <ShowOlder busy={state.isFetchingNextPage} problem={state.nextPageProblem} onPress={() => void state.fetchNextPage()} />
          ) : null
        }
        // A first page with nothing the guardian is asked about can still have older messages behind it: no "none" then.
        ListEmptyComponent={
          state.hasNextPage ? null : (
            <View style={styles.center}>
              <Text style={styles.emptyTitle}>
                {failedFirst ? (state.problem === 'OFFLINE' ? t('acks.offlineTitle') : t('acks.failedTitle')) : t('acks.emptyTitle')}
              </Text>
              <Text style={styles.emptySubtitle}>
                {failedFirst ? (state.problem === 'OFFLINE' ? t('acks.problemOffline') : t('acks.problemFailed')) : t('acks.emptyBody')}
              </Text>
            </View>
          )
        }
        contentContainerStyle={[state.items.length === 0 ? styles.listEmpty : styles.list, { paddingHorizontal: gutter }]}
      />
    </SafeAreaView>
  );
}

function Note({ tone, text }: { readonly tone: Tone; readonly text: string }): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  return (
    <View style={[styles.note, { backgroundColor: colors.toneTint[tone], borderColor: colors[tone] }]} accessibilityLiveRegion="polite">
      <Text style={[styles.noteText, { color: colors[tone] }]}>{text}</Text>
    </View>
  );
}

/** Under the last card while the gateway has an older page: asks for it, and after a failure says so and asks again. */
function ShowOlder({
  busy,
  problem,
  onPress,
}: {
  readonly busy: boolean;
  readonly problem: 'OFFLINE' | 'FAILED' | null;
  readonly onPress: () => void;
}): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t } = useI18n();
  const failed = problem !== null;

  return (
    <View style={styles.older}>
      {problem !== null ? (
        <Note tone={problem === 'OFFLINE' ? 'warning' : 'danger'} text={t(problem === 'OFFLINE' ? 'acks.olderOffline' : 'acks.olderFailed')} />
      ) : null}
      <TouchableOpacity
        style={[styles.olderButton, busy && styles.disabled]}
        onPress={onPress}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel={busy ? undefined : t(failed ? 'acks.retryOlderA11y' : 'acks.showOlderA11y')}
        accessibilityState={{ disabled: busy, busy }}
      >
        <Text style={[styles.olderText, { color: colors.primary }]}>
          {busy ? t('acks.showOlderBusy') : t(failed ? 'acks.retryOlder' : 'acks.showOlder')}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

function AckCard({
  item,
  locale,
  sending,
  failure,
  onConfirm,
  onAnswer,
  onChange,
}: {
  readonly item: AckMine;
  readonly locale: Locale;
  readonly sending: boolean;
  readonly failure: ConfirmOutcome | undefined;
  readonly onConfirm: () => void;
  readonly onAnswer: (yes: boolean) => void;
  readonly onChange: () => void;
}): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t } = useI18n();
  const note = failure ? noteOf(failure, t, item.consent) : null;
  const sent = formatDateTime(item.createdAt, locale);
  const confirmedWhen = item.ackedAt === null ? null : formatDateTime(item.ackedAt, locale);
  // A consent question does not ask about a child who is of age: all of them, and the card takes no answer.
  const grown = allOfAge(item);
  const adults = item.children.filter((child) => child.ofAge);
  const young = item.children.filter((child) => !child.ofAge);

  return (
    <View style={styles.card}>
      <Text style={styles.title} accessibilityRole="header">
        {item.title}
      </Text>
      <Text style={styles.meta}>
        {item.authorName ? t('acks.from', { name: item.authorName, when: sent }) : t('acks.sent', { when: sent })}
      </Text>
      <Text style={styles.body}>{item.body}</Text>
      {item.children.length > 0 ? (
        <Text style={styles.about}>{t('acks.about', { names: item.children.map((child) => child.name).join(', ') })}</Text>
      ) : null}
      {item.consent && !grown && adults.length > 0 ? (
        <Text style={styles.rule}>
          {t(adults.length === 1 ? 'acks.ofAgeSome' : 'acks.ofAgeSomeMany', {
            asked: young.map((child) => child.name).join(', '),
            grown: adults.map((child) => child.name).join(', '),
          })}
        </Text>
      ) : null}
      {/* The school's request, as the sender made it. Never a word about the other guardian. */}
      {grown ? null : <Text style={styles.rule}>{item.consent ? t('acks.ruleAllAnswer') : item.rule === 'ALL' ? t('acks.ruleAll') : t('acks.ruleAny')}</Text>}
      {note ? <Note tone={note.tone} text={note.text} /> : null}
      {/* Always mounted, so a screen reader that follows live regions says what the button turned into. */}
      <View style={styles.action} accessibilityLiveRegion="polite" collapsable={false}>
        {item.consent ? (
          <ConsentAnswer item={item} locale={locale} sending={sending} onAnswer={onAnswer} onChange={onChange} />
        ) : confirmedWhen !== null ? (
          <View
            style={styles.confirmed}
            accessible
            accessibilityLabel={t('acks.confirmedA11y', { title: item.title, when: confirmedWhen })}
          >
            <Text style={[styles.confirmedGlyph, { color: colors.success }]} accessibilityElementsHidden importantForAccessibility="no">
              ✓
            </Text>
            <Text style={[styles.confirmedText, { color: colors.success }]}>{t('acks.confirmedAt', { when: confirmedWhen })}</Text>
          </View>
        ) : (
          <TouchableOpacity
            style={[styles.button, sending && styles.disabled]}
            onPress={onConfirm}
            disabled={sending}
            accessibilityRole="button"
            accessibilityLabel={t('acks.confirmA11y', { title: item.title })}
            accessibilityState={{ disabled: sending, busy: sending }}
          >
            {sending ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.buttonText}>{t('acks.confirm')}</Text>}
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

/**
 * The answer to a question about a consent: the two buttons while it is
 * unanswered, then what was said and when, with the way to change it until the
 * question is ended.
 */
function ConsentAnswer({
  item,
  locale,
  sending,
  onAnswer,
  onChange,
}: {
  readonly item: AckMine;
  readonly locale: Locale;
  readonly sending: boolean;
  readonly onAnswer: (yes: boolean) => void;
  readonly onChange: () => void;
}): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t } = useI18n();
  // Which of the two buttons the answer in the air came from: that one spins.
  const [pressed, setPressed] = useState(true);
  const when = item.answeredAt === null ? null : formatDateTime(item.answeredAt, locale);
  const yes = item.answer === 'YES';
  const grown = allOfAge(item);
  // The school has written a no about these children after the question, and the person's own answer is a yes.
  const overridden = yes ? item.children.filter((child) => child.staffNo) : [];

  const press = (said: boolean): void => {
    setPressed(said);
    onAnswer(said);
  };

  return (
    <>
      {item.answer !== null && when !== null ? (
        <View style={styles.confirmed} accessible accessibilityLabel={t(yes ? 'acks.answeredYesA11y' : 'acks.answeredNoA11y', { title: item.title, when })}>
          <Text
            style={[styles.confirmedGlyph, { color: yes ? colors.success : colors.textMuted }]}
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {yes ? '✓' : '✕'}
          </Text>
          <Text style={[styles.confirmedText, { color: yes ? colors.success : colors.text }]}>
            {t(yes ? 'acks.answeredYes' : 'acks.answeredNo', { when })}
          </Text>
        </View>
      ) : item.closed && !grown ? (
        <Text style={styles.unanswered}>{t('acks.unanswered')}</Text>
      ) : null}
      {overridden.length > 0 ? (
        <Text style={styles.rule}>{t('acks.staffNo', { names: overridden.map((child) => child.name).join(', ') })}</Text>
      ) : null}
      {grown ? (
        <Text style={styles.rule}>{t(item.children.length === 1 ? 'acks.ofAgeAll' : 'acks.ofAgeAllMany')}</Text>
      ) : item.closed ? (
        <Text style={styles.rule}>{t(yes && overridden.length === 0 ? 'acks.closedYes' : 'acks.closedOther')}</Text>
      ) : item.answer !== null ? (
        <TouchableOpacity
          style={[styles.outline, sending && styles.disabled]}
          onPress={onChange}
          disabled={sending}
          accessibilityRole="button"
          accessibilityLabel={t('acks.changeA11y', { title: item.title })}
          accessibilityState={{ disabled: sending, busy: sending }}
        >
          {sending ? <ActivityIndicator color={colors.primary} /> : <Text style={[styles.outlineText, { color: colors.primary }]}>{t('acks.change')}</Text>}
        </TouchableOpacity>
      ) : (
        <View style={styles.choices}>
          <TouchableOpacity
            style={[styles.button, sending && styles.disabled]}
            onPress={() => press(true)}
            disabled={sending}
            accessibilityRole="button"
            accessibilityLabel={t('acks.consentYesA11y', { title: item.title })}
            accessibilityState={{ disabled: sending, busy: sending && pressed }}
          >
            {sending && pressed ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.buttonText}>{t('acks.consentYes')}</Text>}
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.outline, sending && styles.disabled]}
            onPress={() => press(false)}
            disabled={sending}
            accessibilityRole="button"
            accessibilityLabel={t('acks.consentNoA11y', { title: item.title })}
            accessibilityState={{ disabled: sending, busy: sending && !pressed }}
          >
            {sending && !pressed ? (
              <ActivityIndicator color={colors.primary} />
            ) : (
              <Text style={[styles.outlineText, { color: colors.primary }]}>{t('acks.consentNo')}</Text>
            )}
          </TouchableOpacity>
        </View>
      )}
    </>
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 36, paddingVertical: 60 },
  header: { paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.borderSubtle },
  headerTitle: { fontSize: 22, fontWeight: '700', color: c.text },
  headerSubtitle: { fontSize: 13, color: c.textMuted, marginTop: 2 },
  problem: { fontSize: 13, textAlign: 'center', paddingTop: 10 },
  list: { paddingTop: 12, paddingBottom: 24 },
  listEmpty: { flexGrow: 1 },
  card: {
    marginBottom: 10,
    padding: 14,
    borderRadius: 14,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.border,
  },
  title: { fontSize: 17, fontWeight: '700', color: c.text },
  meta: { fontSize: 12, color: c.textMuted, marginTop: 2 },
  body: { fontSize: 15, lineHeight: 22, color: c.text, marginTop: 10 },
  about: { fontSize: 13, fontWeight: '600', color: c.text, marginTop: 10 },
  rule: { fontSize: 13, color: c.textMuted, marginTop: 4 },
  note: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginTop: 10 },
  noteText: { fontSize: 14, fontWeight: '600', lineHeight: 20 },
  action: { marginTop: 12 },
  button: {
    minHeight: 44,
    backgroundColor: c.primary,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  buttonText: { color: c.onPrimary, fontWeight: '700', textAlign: 'center' },
  disabled: { opacity: DISABLED_OPACITY },
  confirmed: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  confirmedGlyph: { fontSize: 18, fontWeight: '700' },
  confirmedText: { flexShrink: 1, fontSize: 15, fontWeight: '700' },
  unanswered: { fontSize: 15, color: c.text },
  choices: { gap: 8 },
  outline: {
    minHeight: 44,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.primary,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 4,
  },
  outlineText: { fontWeight: '700', textAlign: 'center' },
  older: { marginBottom: 10 },
  olderButton: {
    minHeight: 44,
    marginTop: 2,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.primary,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  olderText: { fontWeight: '700', textAlign: 'center' },
  emptyTitle: { fontSize: 18, fontWeight: '700', color: c.text, marginBottom: 8, textAlign: 'center' },
  emptySubtitle: { fontSize: 14, color: c.textMuted, textAlign: 'center', lineHeight: 22 },
}));
