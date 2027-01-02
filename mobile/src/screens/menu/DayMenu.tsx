import React from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useI18n } from '../../context/LocaleContext';
import { weekdayName } from '../../i18n/format';
import { makeStyles } from '../../theme/ThemeContext';

/**
 * One day's dishes, a dish to a line, drawn as the school wrote them.
 *
 * A screen reader hears one unit, "Matsedel måndag: rad, rad". The dishes are the school's own words, so the unit is
 * marked Swedish, which iOS reads with a Swedish voice whatever the app's language; Android has no such mark. `named`
 * writes "Matsedel" above the dishes where nothing else on the screen says what they are; it is not read out, the unit
 * says it already. No line is cut: a large text size wraps them.
 */
export interface DayMenuProps {
  readonly date: string;
  /** One dish per line. */
  readonly text: string;
  readonly named?: boolean;
  /** Where the named box stands among the schedule's cards. */
  readonly style?: StyleProp<ViewStyle>;
}

export function DayMenu({ date, text, named = false, style }: DayMenuProps): React.JSX.Element {
  const styles = useStyles();
  const { t, locale } = useI18n();
  const lines = text.split('\n');
  const spoken = `${t('schoolMenu.spoken', { day: weekdayName(date, locale) })} ${lines.join(', ')}`;
  return (
    <View style={named ? [styles.named, style] : styles.within}>
      {named ? (
        <Text style={styles.label} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {t('schoolMenu.menu')}
        </Text>
      ) : null}
      <Text style={named ? styles.dishes : styles.dishesWithin} accessibilityLabel={spoken} accessibilityLanguage="sv-SE">
        {text}
      </Text>
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  named: {
    backgroundColor: c.lunchSurface,
    borderColor: c.lunchBorder,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginBottom: 8,
  },
  within: { marginTop: 6 },
  label: { color: c.lunchText, fontWeight: '600', marginBottom: 2 },
  dishes: { color: c.text, fontSize: 14 },
  // Inside the lunch card, on its surface.
  dishesWithin: { color: c.lunchText, fontSize: 14 },
}));
