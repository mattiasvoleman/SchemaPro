import React, { useState } from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { useI18n } from '../../context/LocaleContext';
import { dateParts, formatDayHeading, formatShortDate, shiftDate } from '../../i18n/format';
import { knownItems, mayShowMore, weeksOf, type ComingItem } from '../../services/familyComing';
import type { useFamilyComing } from './useFamilyComing';

/** How many lines of a description stand before "Visa hela texten". */
const SHOWN_LINES = 3;

export interface FamilyComingListProps {
  readonly coming: ReturnType<typeof useFamilyComing>;
  /** Whose list it is, where there is another child to take it for. */
  readonly listName?: string;
  /** A guardian's child of age: nothing is listed, and the line says why. */
  readonly ofAgeName?: string;
}

/**
 * The "Kommande" view of the pupil's and the guardian's schedule screen: the
 * tests, hand-ins, dated homework and booked exams ahead, by week. No teacher
 * or group is named.
 */
export function FamilyComingList({ coming, listName, ofAgeName }: FamilyComingListProps): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const { shown, failed, busy, reload, showMore } = coming;

  const heading = (
    <Text style={styles.heading} accessibilityRole="header">
      {listName ? t('coming.titleFor', { name: listName }) : t('coming.title')}
    </Text>
  );
  // The list of children may be older than the answer: a child who came of age since is said the same way.
  const ofAge = ofAgeName ?? (shown?.ofAge ? (listName ?? shown.student.firstName) : undefined);
  if (ofAge) {
    return (
      <View>
        {heading}
        <Text style={styles.line}>{t('coming.ofAge', { name: ofAge })}</Text>
      </View>
    );
  }
  if (!shown) {
    return (
      <View>
        {heading}
        {failed ? (
          <Text style={styles.error}>{t('coming.loadError')}</Text>
        ) : (
          <ActivityIndicator color={colors.primary} style={styles.spinner} accessibilityLabel={t('coming.loading')} />
        )}
      </View>
    );
  }

  const { known, unknown } = knownItems(shown.items);
  // With the years where the period passes a new year: a full year would otherwise read "31 dec–31 dec".
  const years = dateParts(shown.from).year !== dateParts(shown.to).year;
  const periodDay = (date: string) => (years ? `${formatShortDate(date, locale)} ${dateParts(date).year}` : formatShortDate(date, locale));
  return (
    <View>
      {heading}
      {/* Over rows that are still shown, the sentence about the read that failed. */}
      {failed ? <Text style={styles.error}>{t('coming.loadError')}</Text> : null}
      {shown.items.length === 0 ? <Text style={styles.line}>{t('coming.empty')}</Text> : null}
      {weeksOf(known).map((week) => (
        <View key={week.from}>
          <Text style={styles.weekTitle} accessibilityRole="header">
            {t('coming.weekHeading', {
              week: week.number,
              range: `${formatShortDate(week.from, locale)}–${formatShortDate(shiftDate(week.from, 6), locale)}`,
            })}
          </Text>
          {/* The child in the key: two in one class are given the same rows. */}
          {week.items.map((item) => (
            <ComingRow key={`${shown.student.id}-${item.type}-${item.id}`} item={item} />
          ))}
        </View>
      ))}
      {unknown > 0 ? <Text style={styles.update}>{t('coming.update')}</Text> : null}
      <Text style={styles.line}>
        {t('coming.shown', { range: `${periodDay(shown.from)}–${periodDay(shown.to)}` })}
      </Text>
      {failed || mayShowMore(shown) ? (
        // One button for the step and for another try at it.
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{ busy, disabled: busy }}
          disabled={busy}
          onPress={() => (failed ? void reload() : showMore())}
          style={[styles.button, busy && styles.busy]}
        >
          <Text style={styles.buttonText}>{failed ? t('coming.retry') : t('coming.showMore')}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

function ComingRow({ item }: { item: ComingItem }): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const kind = [t(`coming.type.${item.type}`), item.start && item.end ? `${item.start}–${item.end}` : null]
    .filter((part): part is string => Boolean(part))
    .join(' · ');
  return (
    <View style={styles.card}>
      <View style={styles.titleRow}>
        <View style={[styles.dot, { backgroundColor: item.subjectColor ?? colors.primary }]} />
        <Text style={styles.cardTitle}>{`${formatDayHeading(item.date, locale)} · ${item.subject}`}</Text>
      </View>
      <Text style={styles.cardMeta}>{kind}</Text>
      {item.cancelled ? <Text style={styles.badgeCancelled}>{t('coming.cancelled')}</Text> : null}
      {item.title ? <Text style={[styles.cardText, item.cancelled && styles.cancelledText]}>{item.title}</Text> : null}
      {item.details ? <Details text={item.details} /> : null}
    </View>
  );
}

/** A description or a homework text: three lines, and a button for the rest only where something is hidden. */
function Details({ text }: { text: string }): React.JSX.Element {
  const styles = useStyles();
  const { t } = useI18n();
  const [lines, setLines] = useState(0);
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Text style={styles.cardText} numberOfLines={open ? undefined : SHOWN_LINES}>
        {text}
      </Text>
      {/* An unseen copy with no cut: how many lines the whole text takes at this width and text size. */}
      <View style={styles.measure} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text style={styles.cardText} onTextLayout={(event) => setLines(event.nativeEvent.lines.length)}>
          {text}
        </Text>
      </View>
      {lines > SHOWN_LINES ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((was) => !was)}
          style={styles.more}
        >
          <Text style={styles.moreText}>{open ? t('coming.showLess') : t('coming.showWhole')}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  heading: { color: c.text, fontSize: 17, fontWeight: '700', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4 },
  line: { color: c.textMuted, paddingHorizontal: 16, paddingBottom: 8 },
  error: { color: c.danger, paddingHorizontal: 16, paddingBottom: 8 },
  update: { color: c.warning, fontWeight: '600', paddingHorizontal: 16, paddingBottom: 8 },
  spinner: { marginTop: 24 },
  weekTitle: { color: c.textMuted, fontSize: 13, fontWeight: '700', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 6 },
  card: {
    backgroundColor: c.surface,
    borderColor: c.borderSubtle,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginBottom: 8,
  },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  cardTitle: { color: c.text, fontWeight: '600', flexShrink: 1 },
  cardMeta: { color: c.textMuted, fontSize: 12, marginTop: 2 },
  badgeCancelled: { color: c.danger, fontSize: 12, fontWeight: '700', marginTop: 2 },
  cardText: { color: c.text, fontSize: 13, marginTop: 4 },
  cancelledText: { color: c.textMuted, textDecorationLine: 'line-through' },
  measure: { position: 'absolute', left: 0, right: 0, opacity: 0 },
  more: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  moreText: { color: c.primary, fontSize: 13, fontWeight: '600' },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', borderColor: c.border, borderWidth: 1, borderRadius: 10, marginHorizontal: 16, paddingHorizontal: 14, paddingVertical: 10 },
  busy: { opacity: 0.5 },
  buttonText: { color: c.text, fontWeight: '600' },
}));
