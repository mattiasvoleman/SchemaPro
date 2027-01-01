import React from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { makeStyles } from '../../theme/ThemeContext';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/LocaleContext';
import { FamilyWeek } from '../family/FamilyWeek';

/**
 * The pupil's own week: today or the whole week, as the school has published it.
 *
 * The same read and the same screen as the guardian's (screens/family/FamilyWeek.tsx),
 * asked about the pupil's own id: who holds a lesson is what the school chose to
 * show (publicTeacherDisplay, nobody by default), a substitute is marked and not
 * named, and the meal and the breaks are drawn among the lessons.
 *
 * A pupil of age finds their own absence report and leave request under the title (StudentAbsenceScreen.tsx,
 * StudentLeaveScreen.tsx).
 */
export function StudentScheduleScreen({ comingAsked }: { readonly comingAsked?: number }): React.JSX.Element | null {
  const { authState } = useAuth();
  const { t } = useI18n();
  const router = useRouter();
  const styles = useStyles();
  if (!authState.teacherId) return null;
  const ownForms = authState.ofAge ? (
    <View style={styles.links}>
      <TouchableOpacity accessibilityRole="link" style={styles.link} onPress={() => router.push('/(student)/absence')}>
        <Text style={styles.linkText}>{t('studentAbsence.link')}</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="link" style={styles.link} onPress={() => router.push('/(student)/leave')}>
        <Text style={styles.linkText}>{t('studentLeave.link')}</Text>
      </TouchableOpacity>
    </View>
  ) : undefined;
  return (
    <FamilyWeek studentId={authState.teacherId} own title={t('studentSchedule.title')} subtitle={t('childSchedule.body')} selector={ownForms} comingAsked={comingAsked} />
  );
}

const useStyles = makeStyles((c) => ({
  links: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, marginHorizontal: 16 },
  link: { minHeight: 44, justifyContent: 'center' },
  linkText: { color: c.text, fontWeight: '600', textDecorationLine: 'underline' },
}));
