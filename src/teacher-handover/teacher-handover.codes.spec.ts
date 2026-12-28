import {
  STAFF_TEACHER_NOT_QUALIFIED,
  STAFF_TEACHER_OVER_SCOPE,
  STAFF_TEACHER_OVER_SCOPE_HIDDEN,
  STAFF_TEACHER_OVER_TARGET,
  STAFF_TEACHER_OVER_TARGET_HIDDEN,
  STAFF_TEACHER_OVER_TARGET_IN_PERIOD,
} from '../staffing/staffing-checks';
import { ROW_PARAMS, rowFailureOf, TEACHER_HANDOVER_FAILED } from './teacher-handover.codes';

/*
 * A run's row is read by every administrator of the school, one without HR-läs among them (RLS gives them the table), and it keeps the refusal a step was stopped by. Every
 * finding the tjänst's judge can give is put through here with everything it says.
 */

const POST = { atGroup: '7A', atSubject: 'Matematik' };
const FIGURES = { minutes: 1210, target: 1100, limit: 1155, from: '2027-01-11', to: '2027-06-11', hours: 720.5 };

/** The code of each finding, everything it says, and the code the row keeps. */
const FINDINGS: [string, Record<string, string | number>, string, Record<string, string | number>][] = [
  [STAFF_TEACHER_NOT_QUALIFIED, { role: 'TEACHER', subject: 'Matematik', grades: '7' }, STAFF_TEACHER_NOT_QUALIFIED, { role: 'TEACHER', subject: 'Matematik', grades: '7' }],
  [STAFF_TEACHER_OVER_TARGET, { role: 'TEACHER', minutes: FIGURES.minutes, target: FIGURES.target, limit: FIGURES.limit, tolerance: 5 }, STAFF_TEACHER_OVER_TARGET_HIDDEN, { role: 'TEACHER', tolerance: 5 }],
  [STAFF_TEACHER_OVER_TARGET_IN_PERIOD, { role: 'CO_TEACHER', minutes: FIGURES.minutes, target: FIGURES.target, limit: FIGURES.limit, tolerance: 5, from: FIGURES.from, to: FIGURES.to }, STAFF_TEACHER_OVER_TARGET_HIDDEN, { role: 'CO_TEACHER', tolerance: 5 }],
  [STAFF_TEACHER_OVER_TARGET_HIDDEN, { role: 'TEACHER', tolerance: 5 }, STAFF_TEACHER_OVER_TARGET_HIDDEN, { role: 'TEACHER', tolerance: 5 }],
  [STAFF_TEACHER_OVER_SCOPE, { role: 'TEACHER', hours: FIGURES.hours, limit: 700 }, STAFF_TEACHER_OVER_SCOPE_HIDDEN, { role: 'TEACHER' }],
  [STAFF_TEACHER_OVER_SCOPE_HIDDEN, { role: 'TEACHER' }, STAFF_TEACHER_OVER_SCOPE_HIDDEN, { role: 'TEACHER' }],
];

describe('what a handover’s row keeps of a refusal (V2b2, granskningen H4)', () => {
  it.each(FINDINGS)('%s is kept without the figures of anybody’s tjänst', (code, said, kept, params) => {
    const failure = rowFailureOf(code, { ...said, ...POST });
    expect(failure.errorCode).toBe(kept);
    expect(failure.errorParams).toEqual({ ...params, ...POST });
  });

  it('keeps nothing that is not on the list, whatever a later refusal says', () => {
    const failure = rowFailureOf('MASTER_LESSON_REFUSED', { className: '7A', teacherName: 'Alva Ek', percent: 80, reduction: 20, atGroup: '7A' });
    expect(failure.errorParams).toEqual({ atGroup: '7A' });
  });

  it('lists no name of a figure', () => {
    for (const name of Object.keys(FIGURES)) expect(ROW_PARAMS.has(name)).toBe(false);
  });

  it('keeps what a sentence of the run needs: who is gone, and what holds the schedule', () => {
    expect(rowFailureOf('TEACHER_HANDOVER_PERSON_GONE', { who: 'FROM' }).errorParams).toEqual({ who: 'FROM' });
    expect(rowFailureOf('SCHEDULE_BUSY', { by: 'RUN' }).errorParams).toEqual({ by: 'RUN' });
  });

  it('keeps the general code for what is not a name of a code, and no params', () => {
    expect(rowFailureOf('Teacher Alva Ek is busy', { minutes: 5 })).toMatchObject({ errorCode: TEACHER_HANDOVER_FAILED, errorParams: null });
  });
});
