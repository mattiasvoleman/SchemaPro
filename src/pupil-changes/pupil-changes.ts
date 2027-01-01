/**
 * A change of a pupil's class, or the end of their time at school, planned for a day (PupilChanges, 20270508090000).
 * START: the date is the pupil's first day, in the class, and the pupil is in no class until then. MOVE: the date is the
 * first day in the new class. END: the date is the last day at school, and the change is made the day after.
 */

export const PUPIL_CHANGES_JOB = 'pupil-changes';
/** A change is made within minutes of the school's midnight, and one that failed technically is tried again. */
export const PUPIL_CHANGES_INTERVAL_MS = 5 * 60_000;
/** How many due rows one pass takes; the rest wait for the next. */
export const PUPIL_CHANGES_PER_TICK = 200;

/** Asked of the person who plans. */
export const PUPIL_CHANGE_NOT_FOUND = 'PUPIL_CHANGE_NOT_FOUND';
export const PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL = 'PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL';
export const PUPIL_CHANGE_NO_ACTIVE_YEAR = 'PUPIL_CHANGE_NO_ACTIVE_YEAR';
export const PUPIL_CHANGE_DATE_OUTSIDE = 'PUPIL_CHANGE_DATE_OUTSIDE';
/** The same of a first day, in the words of a start. */
export const PUPIL_CHANGE_START_DATE_OUTSIDE = 'PUPIL_CHANGE_START_DATE_OUTSIDE';
export const PUPIL_CHANGE_NEEDS_A_CLASS_NOW = 'PUPIL_CHANGE_NEEDS_A_CLASS_NOW';
export const PUPIL_CHANGE_ALREADY_IN_CLASS = 'PUPIL_CHANGE_ALREADY_IN_CLASS';
export const PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS = 'PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS';
export const PUPIL_CHANGE_START_HAS_A_CLASS = 'PUPIL_CHANGE_START_HAS_A_CLASS';
export const PUPIL_CHANGE_START_IN_TEACHING_GROUPS = 'PUPIL_CHANGE_START_IN_TEACHING_GROUPS';

/** A rule's no when the change is made: kept on the row (refusedCode), which the job then leaves for a person. */
export const PUPIL_CHANGE_CLASS_GONE = 'PUPIL_CHANGE_CLASS_GONE';
export const PUPIL_CHANGE_CLASS_NOT_THIS_YEAR = 'PUPIL_CHANGE_CLASS_NOT_THIS_YEAR';

export type PupilChangeRefusal =
  | typeof PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL
  | typeof PUPIL_CHANGE_CLASS_GONE
  | typeof PUPIL_CHANGE_CLASS_NOT_THIS_YEAR
  | typeof PUPIL_CHANGE_ALREADY_IN_CLASS
  | typeof PUPIL_CHANGE_START_HAS_A_CLASS;

/** The sentences, in English as the other problems are; the web says its own from the code. */
export const PUPIL_CHANGE_MESSAGES: Record<string, string> = {
  [PUPIL_CHANGE_NOT_FOUND]: 'There is no waiting change with that id for this pupil.',
  [PUPIL_CHANGE_NEEDS_AN_ACTIVE_PUPIL]: 'A change is planned for an active pupil only.',
  [PUPIL_CHANGE_NO_ACTIVE_YEAR]: 'There is no active läsår to plan a change in.',
  [PUPIL_CHANGE_DATE_OUTSIDE]: 'The day is not within the active läsår, or has passed.',
  [PUPIL_CHANGE_START_DATE_OUTSIDE]: 'The first day is not within the active läsår, or is not after today.',
  [PUPIL_CHANGE_NEEDS_A_CLASS_NOW]: 'A class change is planned for a pupil who is in a class this läsår.',
  [PUPIL_CHANGE_ALREADY_IN_CLASS]: 'The pupil is already in that class.',
  [PUPIL_CHANGE_ENDS_BEFORE_IT_STARTS]: 'The last day at school is before the day of the class change.',
  [PUPIL_CHANGE_START_HAS_A_CLASS]: 'A start is planned for a pupil who is in no class.',
  [PUPIL_CHANGE_START_IN_TEACHING_GROUPS]: 'The pupil is in teaching groups of the läsår already; a start is planned for one who is in none.',
  [PUPIL_CHANGE_CLASS_GONE]: 'The class no longer exists.',
  [PUPIL_CHANGE_CLASS_NOT_THIS_YEAR]: 'The class is not in the active läsår.',
};
