import React, { useState } from 'react';
import { Modal, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useI18n } from '../context/LocaleContext';
import { HOURS, MINUTES } from '../utils/calendar';
import { usePickerStyles } from './pickerStyles';

/** A time chosen by tapping: the hour, then the minute in fives. Nothing is typed. */
export function TimeButton({ label, value, onChange }: { readonly label: string; readonly value: string; readonly onChange: (time: string) => void }): React.JSX.Element {
  const { t } = useI18n();
  const styles = usePickerStyles();
  const [open, setOpen] = useState(false);
  const hour = value.slice(0, 2);
  const minute = value.slice(3, 5);

  const chips = (values: readonly string[], chosen: string, name: (one: string) => string, pick: (one: string) => void): React.JSX.Element => (
    <View style={styles.wrap}>
      {values.map((one) => (
        <TouchableOpacity
          key={one}
          accessibilityRole="button"
          accessibilityLabel={name(one)}
          accessibilityState={{ selected: one === chosen }}
          style={[styles.chip, one === chosen && styles.chosen]}
          onPress={() => pick(one)}
        >
          <Text style={[styles.cellText, one === chosen && styles.chosenText]}>{one}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );

  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={t('picker.fieldA11y', { label, value })}
        accessibilityHint={t('picker.openClock')}
        style={styles.field}
        onPress={() => setOpen(true)}
      >
        <Text style={styles.fieldText}>{value}</Text>
      </TouchableOpacity>
      {open ? (
        <Modal visible transparent animationType="fade" onRequestClose={() => setOpen(false)}>
          <View style={styles.backdrop}>
            <View style={styles.card} accessibilityViewIsModal>
              <ScrollView>
                <Text style={styles.heading} accessibilityRole="header">
                  {t('picker.fieldA11y', { label, value })}
                </Text>
                <Text style={styles.subheading}>{t('picker.hour')}</Text>
                {chips(HOURS, hour, (one) => t('picker.hourA11y', { hour: one }), (one) => onChange(`${one}:${minute}`))}
                <Text style={styles.subheading}>{t('picker.minute')}</Text>
                {chips(MINUTES, minute, (one) => t('picker.minuteA11y', { minute: one }), (one) => onChange(`${hour}:${one}`))}
              </ScrollView>
              <TouchableOpacity accessibilityRole="button" style={styles.close} onPress={() => setOpen(false)}>
                <Text style={styles.closeText}>{t('picker.done')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}
