import React, { useCallback, useRef, useState } from 'react';
import { Alert, Text, TouchableOpacity, View } from 'react-native';
import { makeStyles } from '../../theme/ThemeContext';
import { useI18n } from '../../context/LocaleContext';
import { formatDate } from '../../i18n/format';
import { mayWithdraw, removeAbsenceReport, removeErrorKey } from '../../services/absenceReports';
import { withinTime } from '../../services/answerLimit';
import type { AbsenceReportRow } from '../../types';

/** How many are shown before the reader asks for the rest; one they may take back is shown wherever it stands. */
const SHOWN = 30;

export interface AbsenceReportListProps {
  readonly reports: readonly AbsenceReportRow[];
  /** The signed-in person: whose reports may be taken back, where the gateway does not say. */
  readonly me: string | null;
  todayFor(studentId: string): string;
  /** The name a row is about; absent where every row is the reader's own. */
  readonly nameOf?: (studentId: string) => string;
  /** A report was taken back, or the gateway would not: the list is read again. */
  onRemoved(): Promise<unknown>;
}

/** What has been reported, newest day first, with a way to take back what the gateway lets the reader take back. */
export function AbsenceReportList({ reports, me, todayFor, nameOf, onRemoved }: AbsenceReportListProps): React.JSX.Element {
  const styles = useStyles();
  const { t, locale } = useI18n();
  const [removing, setRemoving] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // One at a time, until the list has been read again: a second yes sends nothing.
  const inFlight = useRef(false);

  const remove = useCallback(
    async (id: string) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setRemoving(id);
      await removeAbsenceReport(id).catch((error: unknown) => Alert.alert(t('guardian.alertTitle'), t(removeErrorKey(error))));
      // Also after a refusal: the report may be gone, or its day past. An answer that never comes leaves no button off.
      await withinTime(() => onRemoved()).catch(() => undefined);
      inFlight.current = false;
      setRemoving(null);
    },
    [onRemoved, t],
  );

  // Comes later and goes home are stored with 00:00 and 23:59, which are no times anybody reads out.
  const timesOf = (report: AbsenceReportRow): string | null => {
    if (!report.startTime) return null;
    const from = report.startTime.slice(0, 5);
    const to = report.endTime?.slice(0, 5) ?? '';
    if (from === '00:00' && to !== '') return t('guardian.timeUntil', { time: to });
    if (to === '23:59') return t('guardian.timeFrom', { time: from });
    return `${from}–${to}`;
  };
  // Two parts of one day are told apart by their times.
  const whenOf = (report: AbsenceReportRow): string =>
    [formatDate(report.date.slice(0, 10), locale), timesOf(report)].filter(Boolean).join(', ');
  const askToRemove = (report: AbsenceReportRow): void => {
    const date = whenOf(report);
    Alert.alert(
      nameOf ? t('guardian.deleteTitle', { name: nameOf(report.studentId), date }) : t('studentAbsence.deleteTitle', { date }),
      t(nameOf ? 'guardian.deleteBody' : 'studentAbsence.deleteBody'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.delete'), style: 'destructive', onPress: () => void remove(report.id) },
      ],
    );
  };

  if (reports.length === 0) return <Text style={styles.empty}>{t('guardian.reportsEmpty')}</Text>;
  const shown = reports.filter((report, i) => all || i < SHOWN || mayWithdraw(report, me, todayFor(report.studentId)));
  return (
    <>
      {shown.map((report) => (
        <View key={report.id} style={styles.row}>
          <View style={styles.info}>
            {nameOf ? <Text style={styles.name}>{nameOf(report.studentId)}</Text> : null}
            <Text style={styles.meta}>
              {[
                report.date.slice(0, 10),
                t(`guardian.types.${report.type}`),
                timesOf(report) ?? t('common.fullDay'),
              ].join(' · ')}
            </Text>
            {/* Why there is no button to take it back; who made it is not said. */}
            {report.byOther && report.removable === false ? <Text style={styles.meta}>{t('guardian.reportedByOther')}</Text> : null}
          </View>
          {/* Only the reporter takes a report back, and only before its day
              has passed in the school's day: the gateway says which
              (removable) and refuses the rest, so nobody is offered a
              button that can only fail, wherever the phone is. */}
          {mayWithdraw(report, me, todayFor(report.studentId)) ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={
                nameOf
                  ? t('guardian.deleteA11y', { name: nameOf(report.studentId), date: whenOf(report) })
                  : t('studentAbsence.deleteA11y', { date: whenOf(report) })
              }
              accessibilityState={{ disabled: removing !== null, busy: removing === report.id }}
              disabled={removing !== null}
              onPress={() => askToRemove(report)}
              style={[styles.delete, removing !== null && styles.disabled]}
            >
              <Text style={styles.deleteText}>{t('common.delete')}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ))}
      {shown.length < reports.length ? (
        <TouchableOpacity accessibilityRole="button" onPress={() => setAll(true)} style={styles.more}>
          <Text style={styles.moreText}>{t('guardian.showAllReports', { count: reports.length })}</Text>
        </TouchableOpacity>
      ) : null}
    </>
  );
}

const useStyles = makeStyles((c) => ({
  empty: { color: c.textMuted, paddingHorizontal: 16, paddingBottom: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: c.surface,
    borderColor: c.borderSubtle,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginHorizontal: 16,
    marginBottom: 8,
  },
  info: { flexShrink: 1 },
  name: { color: c.text, fontWeight: '600' },
  meta: { color: c.textMuted, fontSize: 12, marginTop: 2 },
  // 44 to touch, without the row growing by as much.
  delete: { minHeight: 44, minWidth: 44, marginVertical: -10, marginLeft: 8, justifyContent: 'center', alignItems: 'flex-end' },
  disabled: { opacity: 0.5 },
  deleteText: { color: c.danger, fontWeight: '600' },
  more: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 16 },
  moreText: { color: c.text, fontWeight: '600', textDecorationLine: 'underline' },
}));
