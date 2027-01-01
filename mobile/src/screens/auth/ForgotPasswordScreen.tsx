import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useI18n } from '../../context/LocaleContext';
import { useNetwork } from '../../context/NetworkContext';
import { requestPasswordReset } from '../../services/auth/passwordReset';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { DISABLED_OPACITY, type Tone } from '../../theme/tokens';
import { FORM_MAX } from '../../layout/responsive';

/** A sentence the screen says, shown and read aloud. */
interface Said {
  readonly tone: Tone;
  readonly text: string;
}

/** Auth's own limit for one address: a mail asked for again sooner is refused. */
const AGAIN_AFTER_MS = 60_000;

/** Enough of an address to be worth sending: the service decides the rest, and says nothing about it. */
const AN_ADDRESS = /^[^\s@]+@[^\s@]+$/;

/**
 * Glömt lösenordet?: the address, and a link in the mail that opens the web's
 * page for a new password in the phone's browser. Nobody is signed in here.
 *
 * The screen never says whether the address has an account: every answer of
 * the service reads the same. Nothing is sent without a network.
 */
export function ForgotPasswordScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const { networkState } = useNetwork();
  const router = useRouter();
  const given = useLocalSearchParams().email;

  const [email, setEmail] = useState(typeof given === 'string' ? given : '');
  const [said, setSaid] = useState<Said | null>(null);
  const [sending, setSending] = useState(false);
  /** The address just asked for, for as long as a second mail would be refused and the screen would say the same. */
  const [asked, setAsked] = useState<string | null>(null);
  /** One request at a time: a second tap before the render is dropped. */
  const inFlight = useRef(false);

  // Let go after a while: the mail can have been lost, and a gateway's 502 reads as an answer too.
  useEffect(() => {
    if (asked === null) return undefined;
    const timer = setTimeout(() => setAsked(null), AGAIN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [asked]);

  const address = email.trim();
  const canSend = AN_ADDRESS.test(address) && !sending && asked !== address;

  /** iOS has no live regions: it is told. Android reads the region the sentence appears in, and is not told twice. */
  const say = useCallback((tone: Tone, text: string): void => {
    setSaid({ tone, text });
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text);
  }, []);

  const send = useCallback(async (): Promise<void> => {
    if (inFlight.current || !AN_ADDRESS.test(address) || asked === address) return;
    if (networkState.isConnected === false) {
      say('danger', t('reset.offline'));
      return;
    }
    inFlight.current = true;
    setSending(true);
    setSaid(null);
    try {
      if ((await requestPasswordReset(address, locale)) === 'answered') {
        setAsked(address);
        say('success', t('reset.sent'));
      } else {
        say('danger', t('reset.noAnswer'));
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [address, asked, locale, networkState.isConnected, say, t]);

  return (
    <SafeAreaView style={styles.container}>
      <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView keyboardShouldPersistTaps="handled">
          <View style={styles.inner}>
            {/* Named without the arrow, which a screen reader would read out. */}
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('reset.back')} style={styles.back} onPress={() => router.dismissTo('/(auth)/login')}>
              <Text style={styles.backText}>{`‹ ${t('reset.back')}`}</Text>
            </TouchableOpacity>
            <Text style={styles.title} accessibilityRole="header">
              {t('reset.title')}
            </Text>
            <Text style={styles.text}>{t('reset.intro')}</Text>
            <TextInput
              style={styles.input}
              accessibilityLabel={t('login.email')}
              placeholder={t('login.email')}
              placeholderTextColor={colors.textMuted}
              value={email}
              onChangeText={setEmail}
              editable={!sending}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              keyboardType="email-address"
              textContentType="emailAddress"
              returnKeyType="send"
              onSubmitEditing={() => void send()}
            />
            {/* Always mounted, so a screen reader that follows live regions reads what appears in it. Not collapsable:
                a View that only lays out is flattened away, and its live region with it. */}
            <View accessibilityLiveRegion="polite" collapsable={false}>
              {said !== null ? (
                <View style={[styles.note, { backgroundColor: colors.toneTint[said.tone], borderColor: colors[said.tone] }]} accessibilityRole="alert">
                  <Text style={[styles.noteText, { color: colors[said.tone] }]}>{said.text}</Text>
                </View>
              ) : null}
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              // Named also while it shows nothing but the spinner.
              accessibilityLabel={t('reset.send')}
              accessibilityState={{ disabled: !canSend, busy: sending }}
              style={[styles.submit, !canSend && styles.disabled]}
              disabled={!canSend}
              onPress={() => void send()}
            >
              {sending ? <ActivityIndicator color={colors.onPrimary} /> : <Text style={styles.submitText}>{t('reset.send')}</Text>}
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  keyboard: { flex: 1 },
  inner: { width: '100%', maxWidth: FORM_MAX + 56, alignSelf: 'center', paddingHorizontal: 28, paddingVertical: 16, gap: 12 },
  back: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingRight: 16 },
  backText: { color: c.primary, fontSize: 15, fontWeight: '600' },
  title: { color: c.text, fontSize: 24, fontWeight: '800' },
  text: { color: c.textMuted, fontSize: 15, lineHeight: 22 },
  input: {
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.borderStrong,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 15,
    color: c.text,
  },
  note: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  noteText: { fontSize: 14, fontWeight: '600', lineHeight: 20 },
  submit: { backgroundColor: c.primary, borderRadius: 12, alignItems: 'center', justifyContent: 'center', minHeight: 48 },
  submitText: { color: c.onPrimary, fontSize: 16, fontWeight: '700' },
  disabled: { opacity: DISABLED_OPACITY },
}));
