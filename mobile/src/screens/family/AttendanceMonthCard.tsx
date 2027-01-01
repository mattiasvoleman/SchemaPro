import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { makeStyles } from '../../theme/ThemeContext';
import { useI18n } from '../../context/LocaleContext';
import { formatDayHeading, formatMonth } from '../../i18n/format';
import type { AttendanceLesson, AttendanceMonth, AttendanceSums } from '../../services/childAttendance';

const capitalised = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * One month of a pupil's attendance, as the guardian's screen and the pupil's own show it: the sums, what they rest on,
 * and the days with something marked. Every mark is a word, never a colour alone. `basis` is the caller's: a guardian is
 * told how many lessons nobody has reported, and a pupil how many they were at.
 */
export function AttendanceMonthCard({
  month,
  open,
  basis,
}: {
  readonly month: AttendanceMonth;
  readonly open: boolean;
  readonly basis: React.ReactNode;
}): React.JSX.Element {
  const styles = useStyles();
  const { t, locale } = useI18n();
  const [expanded, setExpanded] = useState(open);
  const [year, number] = month.month.split('-').map(Number) as [number, number];
  const name = formatMonth(year, number, locale);

  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.cardTitle}>
        {capitalised(name)}
      </Text>
      {month.sums ? <Sums sums={month.sums} /> : null}
      {basis}
      {month.days.length > 0 ? (
        <>
          <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded }} style={styles.link} onPress={() => setExpanded(!expanded)}>
            <Text style={styles.linkText}>{t(expanded ? 'childAttendance.hideLessons' : 'childAttendance.showLessons', { month: name })}</Text>
          </TouchableOpacity>
          {expanded
            ? month.days.map((day) => (
                <View key={day.date} style={styles.day}>
                  <Text accessibilityRole="header" style={styles.strong}>
                    {capitalised(formatDayHeading(day.date, locale))}
                  </Text>
                  {day.sums && (day.sums.excusedMinutes > 0 || day.sums.unexcusedMinutes > 0) ? (
                    <Text style={styles.muted}>
                      {t('childAttendance.daySums', { excused: day.sums.excusedMinutes, unexcused: day.sums.unexcusedMinutes })}
                    </Text>
                  ) : null}
                  {day.lessons.map((lesson, index) => (
                    <Lesson key={`${lesson.start}-${lesson.subject}-${index}`} lesson={lesson} />
                  ))}
                </View>
              ))
            : null}
        </>
      ) : null}
    </View>
  );
}

function Sums({ sums }: { readonly sums: AttendanceSums }): React.JSX.Element {
  const styles = useStyles();
  const { t } = useI18n();
  const figures: ReadonlyArray<readonly [string, string]> = [
    [t('childAttendance.sums.excused'), t('childAttendance.sums.minutes', { minutes: sums.excusedMinutes })],
    [t('childAttendance.sums.unexcused'), t('childAttendance.sums.minutes', { minutes: sums.unexcusedMinutes })],
    [t('childAttendance.sums.late'), String(sums.lateCount)],
  ];
  return (
    <View style={styles.sums}>
      {figures.map(([label, value]) => (
        <View key={label} accessible style={styles.figure}>
          <Text style={styles.muted}>{label}</Text>
          <Text style={styles.strong}>{value}</Text>
        </View>
      ))}
    </View>
  );
}

function Lesson({ lesson }: { readonly lesson: AttendanceLesson }): React.JSX.Element {
  const styles = useStyles();
  const { t } = useI18n();
  return (
    <View accessible style={styles.lesson}>
      <Text style={styles.muted}>{`${lesson.start}–${lesson.end}`}</Text>
      <Text style={styles.subject}>{lesson.subject}</Text>
      <Text style={styles.strong}>{t(`childAttendance.mark.${lesson.mark}`)}</Text>
      {lesson.cover ? <Text style={styles.muted}>{t(`childAttendance.cover.${lesson.cover}`)}</Text> : null}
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
    marginBottom: 12,
    gap: 6,
  },
  cardTitle: { color: c.text, fontSize: 16, fontWeight: '700' },
  strong: { color: c.text, fontSize: 14, fontWeight: '600' },
  muted: { color: c.textMuted, fontSize: 13 },
  subject: { color: c.text, fontSize: 14 },
  sums: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 20, rowGap: 4 },
  figure: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 6 },
  day: { gap: 6, marginTop: 6 },
  lesson: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: 10,
    rowGap: 2,
    borderColor: c.borderSubtle,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  link: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  linkText: { color: c.text, fontWeight: '600', textDecorationLine: 'underline' },
}));
