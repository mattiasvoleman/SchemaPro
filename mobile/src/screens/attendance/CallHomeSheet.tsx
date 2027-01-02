import React, { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Alert, Linking, Modal, Platform, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '../../context/LocaleContext';
import type { MessageKey } from '../../i18n';
import { ApiError } from '../../services/api';
import { callable, fetchCallHome, type CallHome } from '../../services/callHome';
import { noNetwork } from '../../services/network/deviceOffline';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';

/** A question not answered by then is a network that is not there. */
export const CALL_HOME_TIMEOUT_MS = 8_000;

type State =
  | { readonly kind: 'LOADING' }
  | { readonly kind: 'READY'; readonly numbers: CallHome }
  | { readonly kind: 'FAILED'; readonly message: MessageKey };

/** Why there are no numbers, in the words the reader can act on. */
async function failureOf(error: unknown): Promise<MessageKey> {
  if (error instanceof ApiError) return error.code === 'CALL_HOME_NOT_YOURS' ? 'callHome.notYours' : 'callHome.failed';
  return (await noNetwork()) ? 'callHome.offline' : 'callHome.failed';
}

/**
 * The numbers of one pupil's home, asked for when the sheet is opened and gone with it. Mounted when it is opened,
 * so each opening asks anew: each is an entry in the school's read log.
 */
export function CallHomeSheet({
  pupil,
  onClose,
}: {
  readonly pupil: { readonly id: string; readonly name: string };
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { colors } = useAppTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<State>({ kind: 'LOADING' });

  useEffect(() => {
    const controller = new AbortController();
    const giveUp = setTimeout(() => controller.abort(), CALL_HOME_TIMEOUT_MS);
    let current = true;
    setState({ kind: 'LOADING' });
    fetchCallHome(pupil.id, controller.signal)
      .then((numbers) => {
        if (current) setState({ kind: 'READY', numbers });
      })
      .catch(async (error: unknown) => {
        const message = await failureOf(error);
        if (!current) return;
        setState({ kind: 'FAILED', message });
        if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(t(message));
      })
      .finally(() => clearTimeout(giveUp));
    return () => {
      current = false;
      clearTimeout(giveUp);
      controller.abort();
    };
  }, [pupil.id, t]);

  const dial = useCallback(
    // A tablet has no telephone.
    (dials: string, phone: string) =>
      void Linking.openURL(`tel:${dials}`).catch(() => Alert.alert(t('callHome.action'), t('callHome.cannotOpen', { phone }))),
    [t],
  );

  /** A number to press where the text holds one (callable), else the text alone. */
  const row = (key: string, who: string, phone: string) => {
    const dials = callable(phone);
    return dials === null ? (
      <View key={key} accessible accessibilityLabel={`${who} ${phone}`} style={styles.number}>
        <Text style={styles.who}>{who}</Text>
        <Text style={styles.phoneText}>{phone}</Text>
      </View>
    ) : (
      <TouchableOpacity key={key} accessibilityRole="link" accessibilityLabel={`${who} ${phone}`} style={styles.number} onPress={() => dial(dials, phone)}>
        <Text style={styles.who}>{who}</Text>
        <Text style={styles.phone}>{phone}</Text>
      </TouchableOpacity>
    );
  };

  const numbers = state.kind === 'READY' ? state.numbers : null;

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[styles.container, { paddingTop: Platform.OS === 'android' ? insets.top : 0, paddingBottom: insets.bottom }]}>
        <View style={styles.head}>
          <Text accessibilityRole="header" style={styles.title}>
            {t('callHome.actionFor', { name: pupil.name })}
          </Text>
          <TouchableOpacity accessibilityRole="button" style={styles.close} onPress={onClose}>
            <Text style={styles.closeText}>{t('callHome.close')}</Text>
          </TouchableOpacity>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          <Text style={styles.note}>{t('callHome.note')}</Text>
          <View accessibilityLiveRegion="polite" collapsable={false}>
            {state.kind === 'LOADING' ? (
              <View style={styles.loading}>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.line}>{t('callHome.loading')}</Text>
              </View>
            ) : null}
            {state.kind === 'FAILED' ? <Text style={styles.failed}>{t(state.message)}</Text> : null}
          </View>
          {numbers?.ofAge ? (
            <>
              <Text style={styles.line}>{t('callHome.ofAge')}</Text>
              {numbers.pupilPhone === null ? (
                <Text style={styles.line}>{t('callHome.pupilMissing')}</Text>
              ) : (
                row('pupil', t('callHome.pupil', { name: pupil.name }), numbers.pupilPhone)
              )}
            </>
          ) : null}
          {numbers && !numbers.ofAge && numbers.guardians.length === 0 ? <Text style={styles.line}>{t('callHome.none')}</Text> : null}
          {numbers && !numbers.ofAge
            ? numbers.guardians.map((guardian) => row(guardian.id, `${guardian.firstName} ${guardian.lastName}`, guardian.phone))
            : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: c.borderSubtle,
  },
  title: { flexShrink: 1, fontSize: 18, fontWeight: '700', color: c.text },
  close: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'flex-end' },
  closeText: { color: c.primary, fontWeight: '700' },
  body: { paddingHorizontal: 18, paddingVertical: 14, rowGap: 10 },
  note: { fontSize: 13, color: c.textMuted },
  loading: { flexDirection: 'row', alignItems: 'center', columnGap: 10 },
  line: { fontSize: 15, color: c.text },
  failed: { fontSize: 15, color: c.danger },
  number: {
    minHeight: 56,
    justifyContent: 'center',
    borderColor: c.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: c.surface,
  },
  who: { fontSize: 13, color: c.textMuted },
  phone: { fontSize: 18, fontWeight: '700', color: c.text, textDecorationLine: 'underline' },
  phoneText: { fontSize: 18, fontWeight: '700', color: c.text },
}));
