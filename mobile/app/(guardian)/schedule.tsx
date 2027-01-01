import React from 'react';
import { useComingAsked } from '../../src/screens/family/useComingAsked';
import { ChildScheduleScreen } from '../../src/screens/guardian/ChildScheduleScreen';

/** The route reads what a tap on a notice asked for; the screen is told. */
export default function GuardianScheduleRoute(): React.JSX.Element {
  return <ChildScheduleScreen comingAsked={useComingAsked()} />;
}
