import React, { useCallback } from 'react';
import { Alert, Linking, Text, TouchableOpacity, View } from 'react-native';
import { useI18n } from '../context/LocaleContext';
import { useSchoolContact } from '../context/SchoolContactContext';
import { waysOf, type Way } from '../services/schoolContact';
import { makeStyles } from '../theme/ThemeContext';

/**
 * How the school is reached, where the app says to ring or ask it. A number is dialled and an address written to by a tap.
 * Nothing is drawn where the school has filled nothing in, or while nothing is known. `staff`: the office's number, not
 * the one pupils' absence is reported to.
 */
export function SchoolContactCard({ staff = false }: { readonly staff?: boolean }): React.JSX.Element | null {
  const styles = useStyles();
  const { t } = useI18n();
  const contact = useSchoolContact();
  const open = useCallback(
    // A tablet has no telephone, and a phone may have no mail set up.
    (way: Way) => void Linking.openURL(way.href).catch(() => Alert.alert(t('schoolContact.title'), t('schoolContact.cannotOpen', { way: way.text }))),
    [t],
  );
  const ways = contact ? waysOf(contact, staff) : [];
  if (ways.length === 0) return null;
  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.title}>
        {t('schoolContact.title')}
      </Text>
      {ways.map((way) => (
        <TouchableOpacity
          key={way.label}
          accessibilityRole="link"
          accessibilityLabel={`${t(`schoolContact.${way.label}`)} ${way.text}`}
          style={styles.way}
          onPress={() => open(way)}
        >
          <Text style={styles.label}>{t(`schoolContact.${way.label}`)}</Text>
          <Text style={styles.link}>{way.text}</Text>
        </TouchableOpacity>
      ))}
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
    marginTop: 12,
    marginBottom: 12,
  },
  title: { color: c.text, fontSize: 16, fontWeight: '700' },
  way: { minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6 },
  label: { color: c.textMuted, fontSize: 13 },
  link: { color: c.text, fontSize: 14, fontWeight: '600', textDecorationLine: 'underline' },
}));
