/**
 * Codes for refusals whose sentence is already the right one: Swedish, true as it stands, and with no value in it that a catalogue sentence would have to be told.
 *
 * Each is thrown as `code: NAME` beside its sentence, so that a client and a test can hold the refusal by its name and not by its words. The web has NO sentence for any of these
 * on purpose (web/lib/problem-codes.ts): a problem with a code the web has no sentence for is shown as the gateway wrote it (api-error-text.ts), which is what these say. A code
 * that gets a sentence in `common.codes` leaves this file for problems.ts, where the web's contract test then asks for it (src/common/kept-sentences.spec.ts holds both).
 */
export const ADMIN_PROFILE_ADMIN_ONLY = 'ADMIN_PROFILE_ADMIN_ONLY';
export const BLOCK_HAS_NO_POSTS = 'BLOCK_HAS_NO_POSTS';
export const BLOCK_NAMES_NOT_TWO = 'BLOCK_NAMES_NOT_TWO';
export const CHANGES_EMPTY = 'CHANGES_EMPTY';
export const CONSECUTIVE_RULE_HALF = 'CONSECUTIVE_RULE_HALF';
export const COVERAGE_LAYER_NO_GROUP_VIEW = 'COVERAGE_LAYER_NO_GROUP_VIEW';
export const DUTY_SLOTS_OR_BLOCKED_SLOT = 'DUTY_SLOTS_OR_BLOCKED_SLOT';
export const EMPLOYMENT_HISTORY_OWN_ONLY = 'EMPLOYMENT_HISTORY_OWN_ONLY';
export const EXTERNAL_BOOKING_CONTACT_MISSING = 'EXTERNAL_BOOKING_CONTACT_MISSING';
export const EXTERNAL_BOOKING_RULE_NO_DAYS = 'EXTERNAL_BOOKING_RULE_NO_DAYS';
export const FAMILY_WEEK_INVALID = 'FAMILY_WEEK_INVALID';
export const HALF_NAMES_NOT_TWO = 'HALF_NAMES_NOT_TWO';
export const HALF_SUBJECTS_COUNT = 'HALF_SUBJECTS_COUNT';
export const HALVES_EXISTING_OR_NEW = 'HALVES_EXISTING_OR_NEW';
export const HR_READ_ADMIN_ROLES = 'HR_READ_ADMIN_ROLES';
export const HR_READ_ROLES = 'HR_READ_ROLES';
export const IMPORT_ROW_NUMBERS_MISMATCH = 'IMPORT_ROW_NUMBERS_MISMATCH';
export const LOCAL_TIMPLAN_GRADE_SPAN_HALF = 'LOCAL_TIMPLAN_GRADE_SPAN_HALF';
export const LUNCH_RULE_HALF = 'LUNCH_RULE_HALF';
export const LUNCH_WINDOW_ORDER = 'LUNCH_WINDOW_ORDER';
export const ROOM_GRADES_ORDER = 'ROOM_GRADES_ORDER';
export const ROOM_PREFERENCE_GRADES_HALF = 'ROOM_PREFERENCE_GRADES_HALF';
export const ROOM_PREFERENCE_GRADES_ORDER = 'ROOM_PREFERENCE_GRADES_ORDER';
export const ROOM_PREFERENCE_TARGET_AMBIGUOUS = 'ROOM_PREFERENCE_TARGET_AMBIGUOUS';
export const SCOPE_ASSESSMENT_EMPTY = 'SCOPE_ASSESSMENT_EMPTY';
export const SCOPE_DAY_WITHOUT_INITIATIVE = 'SCOPE_DAY_WITHOUT_INITIATIVE';
export const SCOPE_INITIATIVE_WITHOUT_DAY = 'SCOPE_INITIATIVE_WITHOUT_DAY';
export const SCOPE_NOT_IN_FORCE_YEAR = 'SCOPE_NOT_IN_FORCE_YEAR';
export const SCOPE_NUMBERING_UNCOVERED = 'SCOPE_NUMBERING_UNCOVERED';
export const SHARES_LENGTH_INVALID = 'SHARES_LENGTH_INVALID';
export const SHARE_MINUTES_NO_SUCH_SHARE = 'SHARE_MINUTES_NO_SUCH_SHARE';
export const STAGE_STUDENT_MISSING = 'STAGE_STUDENT_MISSING';
export const STUDENTS_ONLY_IN_GROUPS = 'STUDENTS_ONLY_IN_GROUPS';
export const SUPERVISION_AREA_NAME_MISSING = 'SUPERVISION_AREA_NAME_MISSING';
export const SUPERVISION_GRADES_HALF = 'SUPERVISION_GRADES_HALF';
export const TEACHER_TWICE_ON_POST = 'TEACHER_TWICE_ON_POST';
export const TIMPLAN_NO_GRADE_0_IN_TEN_YEAR_YEAR = 'TIMPLAN_NO_GRADE_0_IN_TEN_YEAR_YEAR';
export const TIOARIG_YEAR_TOO_EARLY = 'TIOARIG_YEAR_TOO_EARLY';
export const WORK_RULES_TEACHERS_ONLY = 'WORK_RULES_TEACHERS_ONLY';
