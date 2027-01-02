import React from 'react';
import { Text, View } from 'react-native';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import type { Tone } from '../../theme/tokens';

/** A sentence in a tone's tint and ink, with its words doing the work as the colour does. */
export function LeaveNote({ tone, text }: { readonly tone: Tone; readonly text: string }): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  return (
    <View style={[styles.note, { backgroundColor: colors.toneTint[tone], borderColor: colors[tone] }]} accessibilityRole="alert">
      <Text style={[styles.noteText, { color: colors[tone] }]}>{text}</Text>
    </View>
  );
}

const useStyles = makeStyles(() => ({
  note: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginTop: 12 },
  noteText: { fontSize: 14, fontWeight: '600', lineHeight: 20 },
}));
