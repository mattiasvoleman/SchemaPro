import React, { useCallback } from 'react';
import { Alert, Text, TouchableOpacity, View } from 'react-native';
import { makeStyles } from '../../theme/ThemeContext';
import { useI18n } from '../../context/LocaleContext';
import { mayWithdraw, removeAbsenceReport } from '../../services/absenceReports';
import type { AbsenceReportRow } from '../../types';

export interface AbsenceReportListProps {
  readonly reports: readonly AbsenceReportRow[];
  /** The signed-in person: whose reports may be taken back, where the gateway does not say. */
  readonly me: string | null;
  todayFor(studentId: string): string;
  /** The name a row is about; absent where every row is the reader's own. */
  readonly nameOf?: (studentId: string) => string;
  /** A report was taken back. */
  onRemoved(): Promise<unknown>;
}

/** What has been reported, newest day first, with a way to take back what the gateway lets the reader take back. */
export function AbsenceReportList({ reports, me, todayFor, nameOf, onRemoved }: AbsenceReportListProps): React.JSX.Element {
  const styles = useStyles();
  const { t } = useI18n();

  const remove = useCallback(
    async (id: string) => {
      try {
        await removeAbsenceReport(id);
      } catch {
        Alert.alert(t('guardian.alertTitle'), t('guardian.reportFailed'));
        return;
      }
      await onRemoved();
    },
    [onRemoved, t],
  );

  if (reports.length === 0) return <Text style={styles.empty}>{t('guardian.reportsEmpty')}</Text>;
  return (
    <>
      {reports.map((report) => (
        <View key={report.id} style={styles.row}>
          <View style={styles.info}>
            {nameOf ? <Text style={styles.name}>{nameOf(report.studentId)}</Text> : null}
            <Text style={styles.meta}>
              {[
                report.date.slice(0, 10),
                t(`guardian.types.${report.type}`),
                report.startTime
                  ? `${report.startTime.slice(0, 5)}–${report.endTime?.slice(0, 5) ?? ''}`
                  : t('common.fullDay'),
              ].join(' · ')}
            </Text>
          </View>
          {/* Only the reporter takes a report back, and only before its day
              has passed in the school's day: the gateway says which
              (removable) and refuses the rest, so nobody is offered a
              button that can only fail, wherever the phone is. */}
          {mayWithdraw(report, me, todayFor(report.studentId)) ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t('guardian.deleteA11y')}
              onPress={() => void remove(report.id)}
            >
              <Text style={styles.deleteText}>{t('common.delete')}</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ))}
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
  deleteText: { color: c.danger, fontWeight: '600' },
}));
