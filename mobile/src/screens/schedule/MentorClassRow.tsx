import React from 'react';
import { Text, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import { makeStyles } from '../../theme/ThemeContext';
import { useI18n } from '../../context/LocaleContext';

/**
 * "Min mentorsklass", opening the list. Every teacher has the row, as the
 * web's menu does, and the list says when there is nobody in it: nothing about
 * any pupil is asked before it is opened, so the read log holds what was shown.
 */
export function MentorClassRow({ gutter }: { readonly gutter: number }): React.JSX.Element {
  const styles = useStyles();
  const { t } = useI18n();
  const router = useRouter();
  return (
    <TouchableOpacity accessibilityRole="button" style={[styles.row, { marginHorizontal: gutter }]} onPress={() => router.push('/(app)/mentor-class')}>
      <Text style={styles.rowText}>{t('mentorClass.title')}</Text>
      <Text style={styles.chevron}>›</Text>
    </TouchableOpacity>
  );
}

const useStyles = makeStyles((c) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    marginTop: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surface,
  },
  rowText: { flex: 1, fontSize: 15, fontWeight: '700', color: c.text },
  chevron: { fontSize: 24, color: c.textMuted, fontWeight: '300' },
}));
