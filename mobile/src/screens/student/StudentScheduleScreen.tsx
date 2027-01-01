import React from 'react';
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
 */
export function StudentScheduleScreen({ comingAsked }: { readonly comingAsked?: number }): React.JSX.Element | null {
  const { authState } = useAuth();
  const { t } = useI18n();
  if (!authState.teacherId) return null;
  return <FamilyWeek studentId={authState.teacherId} title={t('studentSchedule.title')} subtitle={t('childSchedule.body')} comingAsked={comingAsked} />;
}
