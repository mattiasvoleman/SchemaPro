import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { useI18n } from '../../context/LocaleContext';
import { formatDate, formatDayHeading, shiftDate } from '../../i18n/format';
import { ApiError } from '../../services/api';
import {
  canStep,
  familyDays,
  fetchFamilySchedule,
  lessonMarks,
  lessonState,
  weekNumber,
  type FamilyDay,
  type FamilyEntry,
  type FamilySchedule,
} from '../../services/familySchedule';
import { Column } from '../../layout/Column';
import { FamilyComingList } from './FamilyComingList';
import { DayMenu } from '../menu/DayMenu';
import { useSchoolMenu } from '../menu/useSchoolMenu';
import { useFamilyComing } from './useFamilyComing';
import { READABLE_MAX, weekColumns } from '../../layout/responsive';

/**
 * One pupil's PUBLISHED week, as the school shows it to families and to the
 * pupil — the same read as the web's /guardian card
 * (services/familySchedule.ts), today or the whole week, stepping only within
 * the weeks the gateway answers. The guardian's "Schema" and the pupil's own
 * are this screen.
 *
 * What it never shows: another pupil, a draft, a note, a cause, an absence
 * reason, or who a substitute replaces. Times are the school's HH:MM, drawn as
 * they come.
 *
 * A read of the week on screen that fails (a pull to refresh on a poor
 * connection) leaves the week there, with the sentence over it. Another child or
 * week is emptied before it is asked for, so what stays is always the one asked
 * for; and a week the server refuses (403, 404) is taken down.
 *
 * The school's menu for the week on screen is its own read (menu/useSchoolMenu):
 * the dishes stand in the day's lunch card, and at the top of a day whose lunch
 * the school does not publish. A menu that cannot be read is said, and the week
 * is shown all the same.
 *
 * The third view, "Kommande", is its own read (FamilyComingList.tsx,
 * useFamilyComing.ts), made only when it is chosen.
 */

type View_ = 'today' | 'week' | 'coming';

const VIEW_LABELS = { today: 'childSchedule.today', week: 'childSchedule.week', coming: 'coming.title' } as const;

export interface FamilyWeekProps {
  /** Whose week: a guardian's child, or the pupil themselves. */
  readonly studentId: string;
  /** The pupil's own week: a planned change is said to them, not about them. */
  readonly own?: boolean;
  readonly title: string;
  readonly subtitle: string;
  /** Drawn under the title: the guardian's choice of child, or a pupil of age's way to their absence report. */
  readonly selector?: React.ReactNode;
  /** What else a pull to refresh reads again (the guardian's children). */
  reload?(): Promise<void>;
  /** Counts the taps on the notice of Kommande's daily summary (useComingAsked): each one shows "Kommande". */
  readonly comingAsked?: number;
  /** "Kommande": the child's name where there is another child, and the name of a child of age, of whom it shows only why. */
  readonly listName?: string;
  readonly ofAgeName?: string;
}

/** The sentence of a planned change: a move from a class the pupil is in, or a start. */
function classChangeKey(change: NonNullable<FamilySchedule['classChange']>, own: boolean) {
  if (change.kind === 'MOVE' && change.currentClassName) return own ? 'childSchedule.classMoveOwn' : 'childSchedule.classMove';
  return own ? 'childSchedule.classStartOwn' : 'childSchedule.classStart';
}

export function FamilyWeek({ studentId, own, title, subtitle, selector, reload, comingAsked, listName, ofAgeName }: FamilyWeekProps): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const [view, setView] = useState<View_>('today');
  const [week, setWeek] = useState<string | null>(null);
  const [schedule, setSchedule] = useState<FamilySchedule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  // The answer that may still land on screen: a slow answer for a child or a
  // week the reader has already left must not replace the current one.
  const asked = useRef(0);
  const { width } = useWindowDimensions();
  const coming = useFamilyComing(studentId, view === 'coming' && !ofAgeName);

  // A tap on the notice, and no other change, moves the view: what is read here is as it stands at the tap.
  useEffect(() => {
    if (!comingAsked) return;
    // Chosen already: choosing it again reads nothing, and the notice says the list has changed.
    if (view === 'coming' && !ofAgeName) void coming.reload();
    setView('coming');
  }, [comingAsked]);

  const loadWeek = useCallback(async () => {
    const ticket = ++asked.current;
    try {
      const answer = await fetchFamilySchedule(studentId, week);
      if (ticket !== asked.current) return;
      setSchedule(answer);
      setError(null);
    } catch (loadError) {
      if (ticket !== asked.current) return;
      // Not a session that could not be renewed (401), which is what a poor connection looks like once the token has run out.
      if (loadError instanceof ApiError && (loadError.status === 403 || loadError.status === 404)) setSchedule(null);
      setError(
        loadError instanceof ApiError && loadError.code === 'WEEK_OUT_OF_RANGE'
          ? t('childSchedule.weekOutOfRange')
          : t('childSchedule.loadError'),
      );
    }
  }, [studentId, week, t]);

  // The read of the child and week on screen now, for a pull begun before the reader moved on.
  const onScreen = useRef(loadWeek);
  useEffect(() => {
    onScreen.current = loadWeek;
    setSchedule(null);
    setError(null);
    void loadWeek();
  }, [loadWeek]);

  const shown = schedule && schedule.student.id === studentId ? schedule : null;
  const menu = useSchoolMenu(shown?.week.from ?? null, shown ? shiftDate(shown.week.from, 6) : null, studentId);

  const onRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await reload?.();
    // Another child or week chosen meanwhile has been asked for already: reading the one left would take its place.
    if (onScreen.current === loadWeek) {
      if (view !== 'coming') {
        // The menu of the week that stood there (another week reads its own), beside the week and never in its way:
        // not awaited, so a menu that does not answer keeps no spinner.
        void menu.reload();
        await loadWeek();
      } else if (!ofAgeName) await coming.reload();
    }
    setIsRefreshing(false);
  }, [reload, loadWeek, menu.reload, view, ofAgeName, coming.reload]);

  const days = useMemo(() => (shown ? familyDays(shown) : []), [shown]);
  const todayDay = shown ? days.find((day) => day.date === shown.today) ?? null : null;
  const columns = view === 'week' ? weekColumns(width, days.length) : 1;
  // How wide the body may grow, from the window and the view alone: a week
  // always has Monday to Friday, so five is exact, and a week still loading
  // (no days yet) does not narrow the body and widen it again.
  const bodyColumns = view === 'week' ? weekColumns(width, 5) : 1;

  const step = (direction: -1 | 1): void => {
    if (!shown) return;
    setView('week');
    setWeek(shiftDate(shown.week.from, 7 * direction));
  };

  // Only the grid takes the week view's wide body. A sentence in its place (a
  // week that failed, a week with nothing on it) keeps the reading column of
  // the controls above it, so it lines up under them instead of starting at
  // the window's edge; the spinner is centred either way.
  const body = (): React.ReactNode => {
    // Its own read: it waits for no week.
    if (view === 'coming') return <FamilyComingList coming={coming} listName={listName} ofAgeName={ofAgeName} />;
    if (!shown) {
      return error ? (
        <Column max={READABLE_MAX}>
          <Text style={styles.errorText}>{error}</Text>
        </Column>
      ) : (
        <ActivityIndicator color={colors.primary} style={styles.spinner} />
      );
    }
    if (view === 'today') {
      return todayDay ? (
        <DayBlock day={todayDay} title={formatDayHeading(todayDay.date, locale)} empty={t('childSchedule.emptyToday')} menu={menu.dishes.get(todayDay.date)} />
      ) : (
        <Text style={styles.emptyBody}>{t('childSchedule.emptyToday')}</Text>
      );
    }
    if (days.every((day) => day.entries.length === 0 && !menu.dishes.has(day.date))) {
      return (
        <Column max={READABLE_MAX}>
          <Text style={styles.emptyBody}>{t('childSchedule.emptyWeek')}</Text>
        </Column>
      );
    }
    return (
      <View style={columns > 1 ? styles.grid : null}>
        {days.map((day) => (
          <View key={day.date} style={columns > 1 ? { width: `${100 / columns}%` } : null}>
            <DayBlock day={day} title={formatDayHeading(day.date, locale)} empty={t('childSchedule.emptyDay')} menu={menu.dishes.get(day.date)} />
          </View>
        ))}
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <ScrollView
        refreshControl={<RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />}
      >
        {/* The controls keep one reading column in every view and while a
            week loads, so a chip never moves from under the finger that
            tapped it; only the body below widens for the week grid. */}
        <Column max={READABLE_MAX}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>{title}</Text>
            <Text style={styles.headerSubtitle}>{subtitle}</Text>
          </View>

          {selector}

          <View style={styles.chipRow}>
            {(['today', 'week', 'coming'] as const).map((value) => (
              <TouchableOpacity
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: view === value }}
                onPress={() => {
                  setView(value);
                  if (value === 'today') setWeek(null);
                }}
                style={[styles.chip, view === value && styles.chipActive]}
              >
                <Text style={[styles.chipText, view === value && styles.chipTextActive]}>
                  {t(VIEW_LABELS[value])}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {view === 'week' && shown ? (
            <View style={styles.stepper}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t('childSchedule.previousWeek')}
                accessibilityState={{ disabled: !canStep(shown, -1) }}
                disabled={!canStep(shown, -1)}
                onPress={() => step(-1)}
                style={[styles.stepButton, !canStep(shown, -1) && styles.stepDisabled]}
              >
                <Text style={styles.stepText}>‹</Text>
              </TouchableOpacity>
              <Text style={styles.weekLabel}>{t('childSchedule.weekLabel', { week: weekNumber(shown.week.isoWeek) })}</Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={t('childSchedule.nextWeek')}
                accessibilityState={{ disabled: !canStep(shown, 1) }}
                disabled={!canStep(shown, 1)}
                onPress={() => step(1)}
                style={[styles.stepButton, !canStep(shown, 1) && styles.stepDisabled]}
              >
                <Text style={styles.stepText}>›</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {view !== 'coming' && shown?.upcomingClass ? (
            <View style={styles.body}>
              <Text style={styles.emptyBody}>
                {t('childSchedule.upcomingClass', { className: shown.upcomingClass.name, date: formatDate(shown.upcomingClass.from, locale) })}
              </Text>
            </View>
          ) : null}

          {view !== 'coming' && shown?.classChange ? (
            <View style={styles.body}>
              <Text style={styles.emptyBody}>
                {t(classChangeKey(shown.classChange, own === true), {
                  name: shown.student.firstName,
                  className: shown.classChange.className,
                  current: shown.classChange.currentClassName ?? '',
                  date: formatDate(shown.classChange.date, locale),
                })}
              </Text>
            </View>
          ) : null}

          {/* Over a week that is still shown, the sentence about the read that failed. */}
          {view !== 'coming' && error && shown ? (
            <View style={styles.body}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          {/* Where the week itself could not be read, its sentence says it: no second one about the menu. */}
          {view !== 'coming' && menu.failed && error === null && shown ? (
            <View style={styles.body}>
              <Text style={styles.emptyBody}>{t('schoolMenu.loadFailed')}.</Text>
            </View>
          ) : null}
        </Column>

        <Column max={bodyColumns > 1 ? 1376 : READABLE_MAX}>
          <View style={styles.body}>{body()}</View>
          <View style={styles.footerSpace} />
        </Column>
      </ScrollView>
    </SafeAreaView>
  );
}

function DayBlock({ day, title, empty, menu }: { day: FamilyDay; title: string; empty: string; menu?: string }): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  // The dishes stand at the day's lunch, and at the top of a day whose lunch the school does not publish.
  const atLunch = day.entries.find((entry) => entry.kind === 'LUNCH')?.key;
  return (
    <View style={styles.day}>
      <Text style={styles.dayTitle}>{title}</Text>
      {menu && atLunch === undefined ? <DayMenu date={day.date} text={menu} named style={styles.menuBox} /> : null}
      {day.entries.length === 0 ? (
        <Text style={styles.emptyBody}>{empty}</Text>
      ) : (
        day.entries.map((entry) => (
          <EntryRow key={entry.key} entry={entry}>
            {menu && entry.key === atLunch ? <DayMenu date={day.date} text={menu} /> : null}
          </EntryRow>
        ))
      )}
    </View>
  );
}

function EntryRow({ entry, children }: { entry: FamilyEntry; children?: React.ReactNode }): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { t, locale } = useI18n();
  const time = `${entry.start}–${entry.end}`;
  if (entry.kind !== 'LESSON') {
    return (
      <View style={[styles.card, entry.kind === 'LUNCH' ? styles.cardLunch : styles.cardRast]}>
        <Text style={entry.kind === 'LUNCH' ? styles.cardTitleLunch : styles.cardTitleRast}>
          {entry.kind === 'LUNCH' ? t('common.lunch') : entry.name}
        </Text>
        <Text style={styles.cardMeta}>{time}</Text>
        {children}
      </View>
    );
  }
  const { lesson } = entry;
  const state = lessonState(lesson);
  const details = [time, lesson.room, ...lesson.teachers].filter((part): part is string => Boolean(part));
  const marks = lessonMarks(lesson, t, locale);
  return (
    <View style={[styles.card, state === 'cancelled' && styles.cardCancelled]}>
      <View style={styles.titleRow}>
        <View style={[styles.dot, { backgroundColor: lesson.subjectColor ?? colors.primary }]} />
        <Text style={[styles.cardTitle, state === 'cancelled' && styles.cancelledText]}>{lesson.subject}</Text>
      </View>
      {state === 'cancelled' ? <Text style={styles.badgeCancelled}>{t('common.cancelled')}</Text> : null}
      {state === 'substitute' ? <Text style={styles.badgeSubstitute}>{t('childSchedule.substitute')}</Text> : null}
      <Text style={styles.cardMeta}>{details.join(' · ')}</Text>
      {marks.length > 0 ? <Text style={styles.cardMarks}>{marks.join(' · ')}</Text> : null}
      {/* Lektionslogg: what the teacher chose to write for the lesson. */}
      {lesson.topic ? (
        <Text style={styles.cardLog}>
          <Text style={styles.cardLogLabel}>{t('childSchedule.topic')}: </Text>
          {lesson.topic}
        </Text>
      ) : null}
      {lesson.homework ? (
        <Text style={styles.cardLog}>
          <Text style={styles.cardLogLabel}>{t('childSchedule.homework')}: </Text>
          {lesson.homework}
        </Text>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((c) => ({
  container: { flex: 1, backgroundColor: c.background },
  center: { padding: 32, alignItems: 'center' },
  header: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },
  headerTitle: { color: c.text, fontSize: 22, fontWeight: '700' },
  headerSubtitle: { color: c.textMuted, fontSize: 13, marginTop: 2 },
  errorText: { color: c.danger, paddingHorizontal: 16, paddingBottom: 8 },
  spinner: { marginTop: 24 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingTop: 8 },
  chip: { borderColor: c.border, borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: c.primary, borderColor: c.primary },
  chipText: { color: c.textMuted, fontSize: 13 },
  chipTextActive: { color: c.onPrimary, fontWeight: '600' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 12 },
  stepButton: { borderColor: c.border, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 4 },
  stepDisabled: { opacity: 0.35 },
  stepText: { color: c.text, fontSize: 20 },
  weekLabel: { color: c.text, fontWeight: '600', minWidth: 80, textAlign: 'center' },
  body: { paddingTop: 8 },
  day: { paddingTop: 8 },
  dayTitle: { color: c.textMuted, fontSize: 13, fontWeight: '700', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 6 },
  card: {
    backgroundColor: c.surface,
    borderColor: c.borderSubtle,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginBottom: 8,
  },
  // A cancelled lesson is still read: no fade (its meta line measured 1.7–3.3:1
  // faded), the struck title in muted ink and the word on the badge say it.
  cardCancelled: { backgroundColor: c.background },
  cardLunch: { backgroundColor: c.lunchSurface, borderColor: c.lunchBorder },
  cardTitleLunch: { color: c.lunchText, fontWeight: '600' },
  cardRast: { backgroundColor: c.breakSurface, borderColor: c.breakBorder },
  cardTitleRast: { color: c.breakText, fontWeight: '600' },
  // The dot stays beside the subject's first line: in a day column of the
  // week grid (about 175 pt of text) a long subject wraps beside its colour
  // instead of dropping under it, and the badge has a line of its own, where
  // it cannot push the title out of the card.
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  dot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  cardTitle: { color: c.text, fontWeight: '600', flexShrink: 1 },
  cancelledText: { color: c.textMuted, textDecorationLine: 'line-through' },
  badgeCancelled: { color: c.danger, fontSize: 12, fontWeight: '700', marginTop: 2 },
  badgeSubstitute: { color: c.warning, fontSize: 12, fontWeight: '700', marginTop: 2 },
  cardMeta: { color: c.textMuted, fontSize: 12, marginTop: 2 },
  cardMarks: { color: c.text, fontSize: 13, fontWeight: '700', marginTop: 4 },
  cardLog: { color: c.text, fontSize: 13, marginTop: 4 },
  cardLogLabel: { fontWeight: '600' },
  emptyTitle: { color: c.text, fontSize: 16, fontWeight: '700' },
  emptyBody: { color: c.textMuted, paddingHorizontal: 16, paddingBottom: 8 },
  footerSpace: { height: 32 },
  menuBox: { marginHorizontal: 16 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
}));
