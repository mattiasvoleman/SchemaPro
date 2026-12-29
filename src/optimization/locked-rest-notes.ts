import type { AiEngineConflictDetail } from './interfaces/ai-engine-payload.interface';
import type { LockedNightShort } from '../common/teacher-times';

/**
 * DYGNSVILA: THE NIGHTS A FINISHED RUN COULD NOT DO ANYTHING ABOUT.
 *
 * A teacher's work rule may ask so many minutes of rest between two school days (TeacherWorkRules.minDailyRestMinutes). Where two of the school's own locked lessons already leave
 * less, the generator lays the week all the same and makes that night no shorter (scheduler_solver.py `_add_teacher_rest`). A school that is never told cannot tell a kept rest from
 * one its own locks gave away, so the run says which nights they are, read off the locks it was given (lockedNightsShort). The engine's answer carries nothing about it.
 *
 * Staff-readable, as the wish for a free day is (free-day-wishes.ts): the rest is on the work rule and not on the post. The teacher's Users id rides in the server-only
 * `subjectIds` and is named when the run is read.
 */

export const TEACHER_REST_SHORT_BY_LOCKS = 'TEACHER_REST_SHORT_BY_LOCKS' as const;

export interface LockedRestNight extends LockedNightShort {
  /** The work rule's real id: the row the note is about, and its order among a night's. */
  ruleId: string;
  /** The teacher the note is about. */
  userId: string;
  /** The rest the rule asks. */
  minutes: number;
}

const NIGHTS: Record<number, string> = {
  1: 'Monday and Tuesday',
  2: 'Tuesday and Wednesday',
  3: 'Wednesday and Thursday',
  4: 'Thursday and Friday',
};

const WEEKS: Record<LockedNightShort['weeks'], string> = { ALL: '', ODD: ' in odd weeks', EVEN: ' in even weeks' };

/** The catalogue's English for TEACHER_REST_SHORT_BY_LOCKS (optimization-engine/app/messages.py), rendered here because the engine never says it. */
export function lockedRestMessage(night: Pick<LockedRestNight, 'firstDay' | 'weeks' | 'minutes'>): string {
  return (
    `Locked lessons leave a teacher less than the ${night.minutes} minutes of rest their work rule asks between ` +
    `${NIGHTS[night.firstDay] ?? `day ${night.firstDay} and the next`}${WEEKS[night.weeks]}. The week is laid, and that night was not made shorter.`
  );
}

/** One note a night and teacher, in the conflicts' shape, in weekday order and then by rule. */
export function lockedRestNotes(nights: readonly LockedRestNight[]): AiEngineConflictDetail[] {
  return [...nights]
    .sort((a, b) => a.firstDay - b.firstDay || a.ruleId.localeCompare(b.ruleId))
    .map((night) => ({
      category: 'AVAILABILITY',
      code: TEACHER_REST_SHORT_BY_LOCKS,
      params: { day: night.firstDay, weeks: night.weeks, minutes: night.minutes },
      message: lockedRestMessage(night),
      requirementIds: [],
      roomIds: [],
      constraintIds: [],
      resourceIds: [night.ruleId],
      resourceNames: [],
      subjectIds: [night.userId],
    }));
}
