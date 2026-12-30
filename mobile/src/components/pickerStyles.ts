import { makeStyles } from '../theme/ThemeContext';

/** What the date and the time picker share: the field that opens them, the sheet over the screen and its buttons. Every target is at least 44 points tall; across, the calendar's seven days are narrower than that on a screen 320 points wide (about 38). */
export const usePickerStyles = makeStyles((c) => ({
  label: { color: c.textMuted, fontSize: 12, marginBottom: 6, marginTop: 10 },
  field: {
    backgroundColor: c.background,
    borderColor: c.borderStrong,
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  fieldText: { color: c.text, fontSize: 15 },
  backdrop: { flex: 1, backgroundColor: c.scrim, justifyContent: 'center', padding: 16 },
  card: { backgroundColor: c.surface, borderRadius: 14, padding: 12, width: '100%', maxWidth: 420, alignSelf: 'center', maxHeight: '100%' },
  heading: { color: c.text, fontSize: 16, fontWeight: '700', textAlign: 'center' },
  subheading: { color: c.textMuted, fontSize: 12, marginTop: 8, marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  cell: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  chip: { minWidth: 48, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: c.border },
  chosen: { backgroundColor: c.primary, borderColor: c.primary },
  cellText: { color: c.text, fontSize: 15 },
  chosenText: { color: c.onPrimary, fontWeight: '700' },
  offText: { color: c.textMuted, opacity: 0.45 },
  head: { flex: 1, textAlign: 'center', color: c.textMuted, fontSize: 12, paddingVertical: 4 },
  step: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  stepText: { color: c.text, fontSize: 24 },
  month: { flex: 1 },
  close: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  closeText: { color: c.text, fontWeight: '700' },
}));
