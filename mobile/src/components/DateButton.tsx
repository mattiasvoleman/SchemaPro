import React, { useState } from 'react';
import { Modal, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { useI18n } from '../context/LocaleContext';
import { formatFullDay, formatMonth, formatPickedDay, weekdayHeads } from '../i18n/format';
import { monthGrid, monthOf, shiftMonth, type Month } from '../utils/calendar';
import { usePickerStyles } from './pickerStyles';

interface Props {
  readonly label: string;
  /** "YYYY-MM-DD". */
  readonly value: string;
  /** The first and the last day that can be chosen. */
  readonly min?: string;
  readonly max?: string;
  /** While what holds the date is on its way. */
  readonly disabled?: boolean;
  readonly onChange: (date: string) => void;
}

/** A date chosen by tapping: the field opens a month, Monday first. Nothing is typed. */
export function DateButton({ label, value, min, max, disabled, onChange }: Props): React.JSX.Element {
  const { t, locale } = useI18n();
  const styles = usePickerStyles();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={t('picker.fieldA11y', { label, value: formatFullDay(value, locale) })}
        accessibilityHint={t('picker.openCalendar')}
        accessibilityState={{ disabled: disabled === true }}
        disabled={disabled === true}
        style={styles.field}
        onPress={() => setOpen(true)}
      >
        <Text style={styles.fieldText}>{formatPickedDay(value, locale)}</Text>
      </TouchableOpacity>
      {/* Mounted when opened, so that the calendar starts on the value's month each time. */}
      {open && disabled !== true ? (
        <Calendar
          title={label}
          value={value}
          min={min}
          max={max}
          onPick={(date) => {
            onChange(date);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </View>
  );
}

function Calendar({ title, value, min, max, onPick, onClose }: { title: string; value: string; min: string | undefined; max: string | undefined; onPick: (date: string) => void; onClose: () => void }): React.JSX.Element {
  const { t, locale } = useI18n();
  const styles = usePickerStyles();
  const [month, setMonth] = useState<Month>(() => monthOf(min !== undefined && value < min ? min : value));
  const weeks = monthGrid(month);
  const days = weeks.flat().filter((day): day is string => day !== null);
  // A month with no day to choose on that side is not gone to.
  const back = min === undefined || days[0]! > min;
  const on = max === undefined || days[days.length - 1]! < max;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card} accessibilityViewIsModal>
          <ScrollView>
            <Text style={styles.heading} accessibilityRole="header">
              {title}
            </Text>
            <View style={styles.row}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('picker.previousMonth')} accessibilityState={{ disabled: !back }} disabled={!back} style={styles.step} onPress={() => setMonth(shiftMonth(month, -1))}>
                <Text style={[styles.stepText, !back && styles.offText]}>‹</Text>
              </TouchableOpacity>
              <Text style={[styles.heading, styles.month]} accessibilityLiveRegion="polite">
                {formatMonth(month.year, month.month, locale)}
              </Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('picker.nextMonth')} accessibilityState={{ disabled: !on }} disabled={!on} style={styles.step} onPress={() => setMonth(shiftMonth(month, 1))}>
                <Text style={[styles.stepText, !on && styles.offText]}>›</Text>
              </TouchableOpacity>
            </View>
            {/* The columns' heads are for the eye: each day is read with its weekday. */}
            <View style={styles.row} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              {weekdayHeads(locale).map((head) => (
                <Text key={head} style={styles.head}>
                  {head}
                </Text>
              ))}
            </View>
            {weeks.map((week, index) => (
              <View key={index} style={styles.row}>
                {week.map((day, at) => {
                  if (day === null) return <View key={`empty-${at}`} style={styles.cell} />;
                  const off = (min !== undefined && day < min) || (max !== undefined && day > max);
                  const chosen = day === value;
                  return (
                    <TouchableOpacity
                      key={day}
                      accessibilityRole="button"
                      accessibilityLabel={formatFullDay(day, locale)}
                      accessibilityState={{ selected: chosen, disabled: off }}
                      disabled={off}
                      style={[styles.cell, chosen && styles.chosen]}
                      onPress={() => onPick(day)}
                    >
                      <Text style={[styles.cellText, chosen && styles.chosenText, off && styles.offText]}>{Number(day.slice(8, 10))}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ))}
          </ScrollView>
          <TouchableOpacity accessibilityRole="button" style={styles.close} onPress={onClose}>
            <Text style={styles.closeText}>{t('picker.close')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}
