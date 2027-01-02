import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  SectionList,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TAB_SCREEN_EDGES } from '../tabScreenEdges';
import { makeStyles, useAppTheme } from '../../theme/ThemeContext';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { useSync } from '../../context/SyncContext';
import { formatDayHeading, formatTime, movedFromWhen } from '../../i18n/format';
import { getSupabase } from '../../services/supabase';
import { openLessonForAttendance } from '../../services/roster';
import { fetchNoticeDay } from '../../services/notifications';
import { fetchSupervisionWeek, passCardsOf, type PassCard } from '../../services/supervisionWeek';
import { useColumnLayout } from '../../layout/responsive';
import { reportsOwnAbsence, seesMentorClass } from '../../services/auth/appGate';
import { OpenLessonsRow, useOpenLessonCount } from './OpenLessonsRow';
import { MentorClassRow } from './MentorClassRow';
import { DayMenu } from '../menu/DayMenu';
import { useSchoolMenu } from '../menu/useSchoolMenu';

// ─────────────────────────────────────────────────────────────────────────────
// Read-only schedule for the signed-in teacher.
//
// The schedule is read directly from Supabase under RLS (no gateway
// round-trip). Selecting a lesson asks the gateway for its roster and caches
// both into the encrypted local SQLite store, so the register can be taken
// offline (services/roster.ts).
//
// A lesson names its class or group, as the web's schedule does, and says
// when the teacher holds it as a substitute.
//
// The teacher's rastvaktspass (Rastvakt i vardagen) come from the gateway
// beside them (services/supervisionWeek.ts) and are drawn among the lessons
// as cards that open nothing. A pass read that fails says so and costs the
// schedule none of its lessons.
//
// A teacher, and an administrator who teaches, reports their own absence from
// the top of it (Jag är sjuk, screens/absence), and sees there how many
// lessons wait for their register, with the way to them (OpenLessonsRow).
//
// The school's menu of the same days (screens/menu) stands first under each
// day's heading, on a day without lessons too. It is a row of the list and not
// part of the heading, which iOS holds at the top while the day scrolls by. A
// menu that cannot be read is said and costs the schedule nothing.
// ─────────────────────────────────────────────────────────────────────────────

const DAYS_AHEAD = 7;

interface ScheduleRow {
  readonly id: string;
  readonly date: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly status: string;
  /** Null when the lesson has no subject; the screen says "Lesson" in the reader's language. */
  readonly subjectName: string | null;
  readonly roomName: string | null;
  /** The lesson's class or group; null when its name could not be read. */
  readonly groupName: string | null;
  /** The teacher holds it in another's place. */
  readonly substitute: boolean;
  /** Where it stood before it was moved for its day, on the phone's clock as the times are; null where it was not. */
  readonly movedFrom: { readonly date: string; readonly start: string } | null;
  /** Somebody gave it another room for this day. */
  readonly newRoom: boolean;
}

interface RawLessonRow {
  readonly role?: string;
  readonly lesson: {
    readonly id: string;
    readonly date: string;
    readonly startsAt: string;
    readonly endsAt: string;
    readonly status: string;
    readonly studentGroupId?: string | null;
    readonly movedFromDate?: string | null;
    readonly movedFromStartsAt?: string | null;
    readonly roomId?: string | null;
    readonly roomChangedFromId?: string | null;
    readonly subject: { readonly name: string } | null;
    readonly room: { readonly name: string } | null;
  } | null;
}

/** The days the screen shows: the day of `now` and the seven after it. */
function scheduleWindow(now: number = Date.now()): { from: string; to: string } {
  return {
    from: new Date(now).toISOString().slice(0, 10),
    to: new Date(now + DAYS_AHEAD * 86_400_000).toISOString().slice(0, 10),
  };
}

const dayAfter = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The Monday of `day`'s week, when `day` lies after the days from today: the week a notice opens the screen on. null when those days already show it, or it has passed. */
function laterWeekOf(day: string | null): string | null {
  if (day === null || day <= scheduleWindow().to) return null;
  return dayAfter(day, -((new Date(`${day}T00:00:00.000Z`).getUTCDay() + 6) % 7));
}

/** A lesson, a pass or a day's menu, as the list draws them. */
type ScheduleItem =
  | { readonly kind: 'LESSON'; readonly row: ScheduleRow }
  | { readonly kind: 'PASS'; readonly card: PassCard }
  | { readonly kind: 'MENU'; readonly date: string; readonly text: string };

/** As instants: the lessons' times come from PostgREST (+00:00) and the passes' from the gateway (Z), so the strings do not compare. */
const startOf = (item: Exclude<ScheduleItem, { kind: 'MENU' }>): number => Date.parse(item.kind === 'LESSON' ? item.row.startsAt : item.card.startsAt);

const keyOf = (item: ScheduleItem): string => (item.kind === 'LESSON' ? item.row.id : item.kind === 'PASS' ? item.card.key : `MENU:${item.date}`);

/**
 * The lessons' classes and groups by name. Read by id rather than embedded: a lesson reaches StudentGroups by more
 * than one path (CalendarLessonGroups joins the two as well). A failed read costs the names and nothing else.
 */
async function groupNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await getSupabase()
    .from('StudentGroups')
    .select('id, name')
    .in('id', [...new Set(ids)]);
  if (error) return new Map();
  return new Map(((data ?? []) as { id: string; name: string }[]).map((group) => [group.id, group.name]));
}

async function fetchSchedule(teacherId: string, { from, to }: { from: string; to: string }): Promise<ScheduleRow[]> {

  // The room's key is named: a lesson reaches Rooms by more than one.
  const { data, error } = await getSupabase()
    .from('CalendarLessonTeachers')
    .select(
      'role, lesson:CalendarLessons!inner(id, date, startsAt, endsAt, status, studentGroupId, movedFromDate, movedFromStartsAt, roomId, roomChangedFromId, subject:Subjects(name), room:Rooms!CalendarLessons_roomId_schoolId_fkey(name))',
    )
    .eq('teacherId', teacherId)
    .gte('lesson.date', from)
    .lte('lesson.date', to);
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as unknown as RawLessonRow[];
  const names = await groupNames(rows.flatMap((row) => (row.lesson?.studentGroupId ? [row.lesson.studentGroupId] : [])));
  return rows
    .flatMap((row) => (row.lesson ? [{ ...row.lesson, substitute: row.role === 'SUBSTITUTE' }] : []))
    .map((lesson) => ({
      id: lesson.id,
      date: lesson.date,
      startsAt: lesson.startsAt,
      endsAt: lesson.endsAt,
      status: lesson.status,
      subjectName: lesson.subject?.name ?? null,
      roomName: lesson.room?.name ?? null,
      groupName: (lesson.studentGroupId && names.get(lesson.studentGroupId)) || null,
      substitute: lesson.substitute,
      movedFrom:
        lesson.status !== 'CANCELLED' && lesson.movedFromDate && lesson.movedFromStartsAt
          ? { date: lesson.movedFromDate.slice(0, 10), start: formatTime(lesson.movedFromStartsAt) }
          : null,
      newRoom: lesson.status !== 'CANCELLED' && !!lesson.roomId && !!lesson.roomChangedFromId && lesson.roomId !== lesson.roomChangedFromId,
    }))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export function ScheduleScreen(): React.JSX.Element {
  const { colors } = useAppTheme();
  const styles = useStyles();
  const { authState } = useAuth();
  const { t, locale } = useI18n();
  const { setActiveLesson } = useSync();
  const router = useRouter();
  const notice = useLocalSearchParams<{ notice?: string }>().notice ?? null;
  /** The Monday of the later week a notice opened the screen on; null for the days from today. */
  const [week, setWeek] = useState<string | null>(null);

  useEffect(() => {
    if (notice === null) return;
    let current = true;
    void fetchNoticeDay(notice).then((day) => {
      if (current) setWeek(laterWeekOf(day));
    });
    return () => {
      current = false;
    };
  }, [notice]);

  /** Back to the days from today. The notice is let go of, so that a tap on it again opens its week again. */
  const showFromToday = useCallback((): void => {
    setWeek(null);
    router.setParams({ notice: undefined });
  }, [router]);

  const [rows, setRows] = useState<ScheduleRow[]>([]);
  const [passes, setPasses] = useState<PassCard[]>([]);
  const [passesFailed, setPassesFailed] = useState(false);
  /** The newest read of the lessons and the passes: an older answer arriving late never replaces it. */
  const latestRead = useRef(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const { gutter } = useColumnLayout();
  const openLessons = useOpenLessonCount();
  const reloadOpenLessons = openLessons.reload;
  /** When the schedule was last asked for: the days from today are counted from it, so that the menu keeps to the lessons' days. */
  const [askedAt, setAskedAt] = useState(() => Date.now());
  /** The days on the screen: the later week a notice opened, or those from today. The menu is that of the same days. */
  const shownDays = week === null ? scheduleWindow(askedAt) : { from: week, to: dayAfter(week, 6) };
  const menu = useSchoolMenu(shownDays.from, shownDays.to, authState.teacherId ?? null);

  /** True when the schedule shown is the one just read. */
  const load = useCallback(async (): Promise<boolean> => {
    // Only the newest read lands, in every part of it: a notice changes the week while the days from today may still be on their way.
    const read = ++latestRead.current;
    /** Ends a read. One a newer read has overtaken leaves the spinners to that one, and shows nothing. */
    const end = (shown: boolean): boolean => {
      if (read !== latestRead.current) return false;
      setIsLoading(false);
      setIsRefreshing(false);
      return shown;
    };
    if (!authState.teacherId) return end(false);
    const now = Date.now();
    setAskedAt(now);
    const { from, to } = week === null ? scheduleWindow(now) : { from: week, to: dayAfter(week, 6) };
    // The passes beside the lessons, and never in their way: not awaited, so
    // a slow gateway keeps neither the spinner nor a refresh waiting.
    void fetchSupervisionWeek(from, to).then(
      (fetched) => {
        if (read !== latestRead.current) return;
        setPasses(passCardsOf(fetched));
        setPassesFailed(false);
      },
      () => {
        if (read !== latestRead.current) return;
        setPasses([]);
        setPassesFailed(true);
      },
    );
    try {
      setError(null);
      const fetched = await fetchSchedule(authState.teacherId, { from, to });
      if (read === latestRead.current) setRows(fetched);
      return end(true);
    } catch (err) {
      if (read === latestRead.current) setError(t('schedule.loadError'));
      return end(false);
    }
  }, [authState.teacherId, t, week]);

  useEffect(() => {
    void load();
  }, [load]);

  const onRefresh = useCallback((): void => {
    setIsRefreshing(true);
    reloadOpenLessons();
    void load();
    void menu.reload();
  }, [load, menu.reload, reloadOpenLessons]);

  const sections = useMemo(() => {
    const byDate = new Map<string, Exclude<ScheduleItem, { kind: 'MENU' }>[]>();
    const add = (date: string, item: Exclude<ScheduleItem, { kind: 'MENU' }>) => byDate.set(date, [...(byDate.get(date) ?? []), item]);
    for (const row of rows) add(row.date, { kind: 'LESSON', row });
    for (const card of passes) add(card.date, { kind: 'PASS', card });
    // A day with a menu and nothing of the teacher's own has its heading too.
    for (const date of menu.dishes.keys()) if (!byDate.has(date)) byDate.set(date, []);
    return [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, data]) => {
        const dishes = menu.dishes.get(date);
        const held: ScheduleItem[] = [...data].sort((a, b) => startOf(a) - startOf(b));
        return {
          key: date,
          title: formatDayHeading(date, locale),
          data: dishes ? [{ kind: 'MENU' as const, date, text: dishes }, ...held] : held,
        };
      });
  }, [rows, passes, locale, menu.dishes]);

  const openLesson = useCallback(
    async (row: ScheduleRow): Promise<void> => {
      setOpeningId(row.id);
      try {
        // Every decision is the service's, where jest can reach it: the
        // gateway's list, the cached copy when the gateway does not answer,
        // and a refusal said only after the schedule has been read again.
        const opening = await openLessonForAttendance(
          {
            id: row.id,
            startTime: row.startsAt,
            endTime: row.endsAt,
            subjectName: row.subjectName ?? t('common.lesson'),
            roomName: row.roomName ?? t('common.noValue'),
          },
          load,
        );
        if (opening.kind === 'OPEN') {
          setActiveLesson(opening.lesson, { fromCache: opening.fromCache });
          router.push('/(app)/attendance');
        } else if (opening.message !== null) {
          setError(t(opening.message));
        }
      } catch (err) {
        // The roster arrived but could not be written to this phone.
        setError(t('schedule.openError'));
      } finally {
        setOpeningId(null);
      }
    },
    [load, router, setActiveLesson, t],
  );

  if (isLoading) {
    return (
      <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      </SafeAreaView>
    );
  }

  const nothing = rows.length === 0 && passes.length === 0;
  const noLessons = (
    <>
      <Text style={styles.emptyTitle}>{t('schedule.emptyTitle')}</Text>
      <Text style={styles.emptySubtitle}>{week === null ? t('schedule.emptyBody', { count: DAYS_AHEAD }) : t('schedule.emptyWeekBody')}</Text>
    </>
  );

  return (
    <SafeAreaView style={styles.container} edges={TAB_SCREEN_EDGES}>
      <View style={[styles.header, { paddingHorizontal: gutter }]}>
        <View style={styles.headerWords}>
          <Text style={styles.headerTitle}>{t('schedule.title')}</Text>
          <Text style={styles.headerSubtitle}>
            {week === null ? t('schedule.nextDays', { count: DAYS_AHEAD }) : t('schedule.weekOf', { date: formatDayHeading(week, locale) })}
          </Text>
          {week === null ? null : (
            <TouchableOpacity accessibilityRole="button" onPress={showFromToday}>
              <Text style={styles.fromToday}>{t('schedule.fromToday')}</Text>
            </TouchableOpacity>
          )}
        </View>
        {reportsOwnAbsence(authState.role, authState.teaches) ? (
          <TouchableOpacity accessibilityRole="button" style={styles.sick} onPress={() => router.push('/(app)/absence')}>
            <Text style={styles.sickText}>{t('absence.entry')}</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      <OpenLessonsRow count={openLessons.count} onRetry={openLessons.reload} gutter={gutter} />

      {seesMentorClass(authState.role, authState.teaches) ? <MentorClassRow gutter={gutter} /> : null}

      {error !== null && <Text style={[styles.errorText, { paddingHorizontal: gutter }]}>{error}</Text>}
      {passesFailed && error === null && (
        <Text style={[styles.errorText, { paddingHorizontal: gutter }]}>{t('schedule.passesError')}</Text>
      )}
      {menu.failed && error === null ? <Text style={[styles.menuFailed, { paddingHorizontal: gutter }]}>{t('schoolMenu.loadFailed')}.</Text> : null}

      <SectionList
        sections={sections}
        keyExtractor={keyOf}
        refreshControl={
          <RefreshControl refreshing={isRefreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />
        }
        renderSectionHeader={({ section }) => (
          <Text style={styles.sectionHeader}>{section.title}</Text>
        )}
        renderItem={({ item: entry }) => {
          if (entry.kind === 'MENU') return <DayMenu date={entry.date} text={entry.text} named />;
          if (entry.kind === 'PASS') {
            // A rastvaktspass: the place and the time, and whose it is that
            // day. Nothing to open: the card is all there is to it.
            const card = entry.card;
            // Whose it is that day first: a narrow screen cuts the site, never that.
            const meta = [card.marker ? t(card.marker) : null, card.siteName].filter(Boolean).join('  ·  ');
            // Read aloud whole: the time, the place, the site and whose it is that day.
            const spoken = [
              t('schedule.passA11y', { area: card.areaName }),
              `${formatTime(card.startsAt)}–${formatTime(card.endsAt)}`,
              meta,
            ]
              .filter(Boolean)
              .join(', ');
            return (
              <View
                style={[styles.card, styles.cardPass, card.relieved && styles.cardPassRelieved]}
                accessible
                accessibilityLabel={spoken}
              >
                <View style={styles.cardTime}>
                  <Text style={styles.cardTimeText}>{formatTime(card.startsAt)}</Text>
                  <Text style={styles.cardTimeSub}>{formatTime(card.endsAt)}</Text>
                </View>
                <View style={styles.cardBody}>
                  <Text style={styles.cardSubject} numberOfLines={1}>
                    {`${t('schedule.passTitle')}  ·  ${card.areaName}`}
                  </Text>
                  {meta ? (
                    <Text style={styles.cardMeta} numberOfLines={1}>
                      {meta}
                    </Text>
                  ) : null}
                </View>
              </View>
            );
          }
          const item = entry.row;
          const cancelled = item.status === 'CANCELLED';
          const subject = item.subjectName ?? t('common.lesson');
          const moved = item.movedFrom ? t('marks.movedFrom', { when: movedFromWhen(item.movedFrom, item.date, locale) }) : null;
          const marks = [moved, item.newRoom ? t('marks.newRoom') : null].filter(Boolean);
          const spoken = [
            cancelled ? `${subject}, ${t('common.cancelled')}` : t('schedule.openA11y', { subject }),
            item.groupName,
            item.substitute ? t('schedule.substitute') : null,
            ...marks,
          ]
            .filter(Boolean)
            .join(', ');
          // A cancelled lesson cannot be opened, so it is not offered as one:
          // a screen reader hears the subject and that it is cancelled.
          return (
            <TouchableOpacity
              style={[styles.card, cancelled && styles.cardCancelled]}
              onPress={() => void openLesson(item)}
              disabled={cancelled || openingId !== null}
              accessibilityRole="button"
              accessibilityLabel={spoken}
            >
              <View style={styles.cardTime}>
                <Text style={styles.cardTimeText}>{formatTime(item.startsAt)}</Text>
                <Text style={styles.cardTimeSub}>{formatTime(item.endsAt)}</Text>
              </View>
              <View style={styles.cardBody}>
                <View style={styles.subjectRow}>
                  <Text style={[styles.cardSubject, cancelled && styles.cancelledText]} numberOfLines={1}>
                    {subject}
                  </Text>
                  {cancelled ? <Text style={styles.badgeCancelled}>{t('common.cancelled')}</Text> : null}
                  {item.substitute ? <Text style={styles.badgeSubstitute}>{t('schedule.substitute')}</Text> : null}
                </View>
                <Text style={styles.cardMeta} numberOfLines={1}>
                  {[item.groupName, item.roomName ?? t('common.noValue')].filter(Boolean).join('  ·  ')}
                </Text>
                {marks.length > 0 ? <Text style={styles.cardMoved}>{marks.join(' · ')}</Text> : null}
              </View>
              {openingId === item.id ? (
                <ActivityIndicator color={colors.primary} />
              ) : (
                <Text style={styles.cardChevron}>›</Text>
              )}
            </TouchableOpacity>
          );
        }}
        ListEmptyComponent={<View style={styles.center}>{noLessons}</View>}
        // Days that hold a menu and nothing else are not an empty list to the list: the words stand above them.
        ListHeaderComponent={nothing && sections.length > 0 ? <View style={styles.above}>{noLessons}</View> : null}
        contentContainerStyle={[sections.length === 0 ? styles.listEmpty : styles.list, { paddingHorizontal: gutter }]}
      />
    </SafeAreaView>
  );
}

const useStyles = makeStyles((c) => ({
  container: {
    flex: 1,
    backgroundColor: c.background,
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 36,
    paddingVertical: 60,
  },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: c.borderSubtle,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: c.text,
  },
  headerWords: { flexGrow: 1 },
  sick: {
    minHeight: 44,
    justifyContent: 'center',
    borderColor: c.primary,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  sickText: { color: c.primary, fontWeight: '700' },
  fromToday: { color: c.primary, fontWeight: '700', paddingVertical: 8 },
  headerSubtitle: {
    fontSize: 13,
    color: c.textMuted,
    marginTop: 2,
  },
  errorText: {
    fontSize: 13,
    color: c.danger,
    textAlign: 'center',
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  list: {
    paddingBottom: 24,
  },
  listEmpty: {
    flexGrow: 1,
  },
  above: { alignItems: 'center', paddingHorizontal: 18, paddingTop: 24 },
  menuFailed: { fontSize: 13, color: c.textMuted, textAlign: 'center', paddingTop: 10 },
  sectionHeader: {
    fontSize: 12,
    fontWeight: '700',
    color: c.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    paddingHorizontal: 4,
    paddingTop: 18,
    paddingBottom: 8,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    padding: 14,
    borderRadius: 14,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.border,
    gap: 14,
  },
  // A cancelled lesson is still read: no fade (its meta line measured 1.7–3.3:1
  // faded). The page's ground alone is about 1.1:1 against a card, so the
  // struck subject in muted ink and the word beside it say it; the word is its
  // own text, so a long subject or a large text size truncates the subject
  // and never the word.
  cardCancelled: { backgroundColor: c.background },
  cardPass: {
    borderColor: c.warning,
    borderLeftWidth: 4,
  },
  // A pass somebody else has that day, or nobody: dashed and untinted, as
  // nothing to stand at. Not faded: the 45 % of a cancelled lesson would take
  // the text below AA. iOS draws a dashed border only at one width all round.
  cardPassRelieved: {
    borderStyle: 'dashed',
    borderWidth: 2,
    borderLeftWidth: 2,
    backgroundColor: 'transparent',
  },
  cardTime: {
    alignItems: 'center',
    minWidth: 52,
  },
  cardTimeText: {
    fontSize: 15,
    fontWeight: '700',
    color: c.text,
  },
  cardTimeSub: {
    fontSize: 12,
    color: c.textMuted,
    marginTop: 2,
  },
  cardBody: {
    flex: 1,
  },
  subjectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 2,
  },
  cardSubject: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: '600',
    color: c.text,
  },
  cancelledText: {
    color: c.textMuted,
    textDecorationLine: 'line-through',
  },
  badgeCancelled: {
    fontSize: 12,
    fontWeight: '700',
    color: c.danger,
  },
  badgeSubstitute: {
    fontSize: 12,
    fontWeight: '700',
    color: c.warning,
  },
  cardMeta: {
    fontSize: 13,
    color: c.textMuted,
  },
  cardMoved: { color: c.text, fontSize: 12, fontWeight: '700', marginTop: 2 },
  cardChevron: {
    fontSize: 24,
    color: c.textMuted,
    fontWeight: '300',
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: c.text,
    marginBottom: 8,
  },
  emptySubtitle: {
    fontSize: 14,
    color: c.textMuted,
    textAlign: 'center',
    lineHeight: 22,
  },
}));
