import React from 'react';
import { useComingAsked } from '../../src/screens/family/useComingAsked';
import { StudentScheduleScreen } from '../../src/screens/student/StudentScheduleScreen';

/** The route reads what a tap on a notice asked for; the screen is told. */
export default function StudentScheduleRoute(): React.JSX.Element {
  return <StudentScheduleScreen comingAsked={useComingAsked()} />;
}
